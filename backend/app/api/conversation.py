"""Temporary two-person conversations. The server handles text only."""

from base64 import b64encode
from dataclasses import dataclass, field
from hmac import compare_digest
from secrets import token_urlsafe
from threading import Lock
from time import time
from urllib.parse import urlsplit

import cv2
from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field

from app.core.dependencies import get_current_user
from app.models.user import User

router = APIRouter(prefix="/api/conversation", tags=["Conversación compartida"])
ROOM_TTL = 30 * 60
MAX_ROOMS = 100
MAX_MESSAGES = 100
lock = Lock()


@dataclass
class Room:
    owner: int
    invitation: str
    expires_at: float
    guest_key: str | None = None
    closed: bool = False
    messages: list[dict] = field(default_factory=list)


rooms: dict[str, Room] = {}


class CreateRoom(BaseModel):
    origin: str = Field(max_length=250)


class JoinRoom(BaseModel):
    invitation: str = Field(min_length=1, max_length=100)
    guest_key: str = Field(min_length=32, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")


class Message(BaseModel):
    text: str = Field(min_length=1, max_length=1000)
    client_id: str = Field(min_length=32, max_length=100)


def find_room(room_id: str) -> Room:
    room = rooms.get(room_id)
    if room and room.expires_at <= time():
        del rooms[room_id]
        room = None
    if room is None:
        raise HTTPException(404, "La invitación venció o la sala ya no existe.")
    return room


def for_owner(room_id: str, user: User) -> Room:
    room = find_room(room_id)
    if room.owner != user.id:
        raise HTTPException(404, "La sala no está disponible.")
    return room


def for_guest(room_id: str, key: str) -> Room:
    room = find_room(room_id)
    if not room.guest_key or not compare_digest(room.guest_key.encode(), key.encode()):
        raise HTTPException(403, "Este dispositivo no tiene acceso a la sala.")
    return room


def state(room: Room) -> dict:
    return {
        "closed": room.closed,
        "guest_joined": room.guest_key is not None,
        "messages": list(room.messages),
    }


def append_message(room: Room, message: Message, role: str) -> dict:
    if room.closed:
        raise HTTPException(410, "La conversación ha finalizado.")
    if not room.guest_key:
        raise HTTPException(409, "Espera a que el invitado se una.")
    text = message.text.strip()
    if not text:
        raise HTTPException(422, "Escribe un mensaje.")
    if any(item["id"] == message.client_id and item["role"] == role for item in room.messages):
        return state(room)
    if len(room.messages) >= MAX_MESSAGES:
        raise HTTPException(409, "La sala alcanzó su límite de mensajes.")
    room.messages.append({
        "id": message.client_id, "role": role, "text": text, "sent_at": int(time() * 1000),
    })
    return state(room)


@router.post("/rooms", status_code=201)
def create_room(body: CreateRoom, user: User = Depends(get_current_user)):
    try:
        origin = urlsplit(body.origin)
        valid = (
            origin.scheme in ("http", "https") and origin.hostname and not origin.username
            and not origin.password and origin.path in ("", "/") and not origin.query and not origin.fragment
        )
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(422, "La dirección de invitación no es válida.")
    room_id, invitation = token_urlsafe(16), token_urlsafe(24)
    url = f"{body.origin.rstrip('/')}/?sala={room_id}#{invitation}"
    qr = cv2.QRCodeEncoder_create().encode(url)
    qr = cv2.copyMakeBorder(qr, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=255)
    ok, png = cv2.imencode(".png", qr)
    if not ok:
        raise HTTPException(500, "No se pudo generar el QR.")
    with lock:
        for expired in [key for key, room in rooms.items() if room.expires_at <= time()]:
            del rooms[expired]
        # Una sala por cuenta: abrir otra cierra la anterior (por ejemplo, si se cerró o
        # recargó la pestaña donde estaba, que es la única que guardaba la invitación).
        for previous in [key for key, room in rooms.items() if room.owner == user.id]:
            rooms[previous].closed = True
            del rooms[previous]
        if len(rooms) >= MAX_ROOMS:
            raise HTTPException(503, "Hay demasiadas salas. Intenta más tarde.")
        rooms[room_id] = Room(user.id, invitation, time() + ROOM_TTL)
    return {"id": room_id, "url": url, "qr": b64encode(png.tobytes()).decode("ascii")}


@router.get("/rooms/{room_id}")
def host_state(room_id: str, response: Response, user: User = Depends(get_current_user)):
    response.headers["Cache-Control"] = "no-store"
    with lock:
        return state(for_owner(room_id, user))


@router.post("/rooms/{room_id}/messages")
def host_send(room_id: str, body: Message, user: User = Depends(get_current_user)):
    with lock:
        return append_message(for_owner(room_id, user), body, "host")


@router.post("/rooms/{room_id}/close")
def host_close(room_id: str, user: User = Depends(get_current_user)):
    with lock:
        room = for_owner(room_id, user)
        room.closed = True
        return state(room)


@router.post("/rooms/{room_id}/join")
def join_room(room_id: str, body: JoinRoom):
    with lock:
        room = find_room(room_id)
        if not compare_digest(room.invitation.encode(), body.invitation.encode()):
            raise HTTPException(403, "La invitación no es válida.")
        if room.closed:
            raise HTTPException(410, "La conversación ha finalizado.")
        if room.guest_key and not compare_digest(room.guest_key, body.guest_key):
            raise HTTPException(409, "La sala ya tiene un invitado.")
        room.guest_key = body.guest_key
        return state(room)


@router.get("/rooms/{room_id}/guest")
def guest_state(room_id: str, response: Response, key: str = Header(alias="X-Guest-Key")):
    response.headers["Cache-Control"] = "no-store"
    with lock:
        return state(for_guest(room_id, key))


@router.post("/rooms/{room_id}/guest/messages")
def guest_send(room_id: str, body: Message, key: str = Header(alias="X-Guest-Key")):
    with lock:
        return append_message(for_guest(room_id, key), body, "guest")
