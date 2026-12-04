import { Hand, LoaderCircle, LockKeyhole, MessagesSquare, Send, WifiOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { authenticatedFetch, readApiError } from "../services/auth";
import "./SharedConversation.css";

interface SharedMessage {
  id: string;
  role: "host" | "guest";
  text: string;
  sent_at: number;
}

interface RoomState {
  closed: boolean;
  guest_joined: boolean;
  messages: SharedMessage[];
}

interface Invitation {
  id: string;
  url: string;
  qr: string;
}

const path = "/api/conversation/rooms";
const messageOf = (error: unknown) => error instanceof Error ? error.message : "No se pudo conectar con la sala.";
const messageTime = new Intl.DateTimeFormat("es-PE", { hour: "2-digit", minute: "2-digit" });
const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (value) => value.toString(16).padStart(2, "0")).join("");

function invitationOrigin() {
  if (import.meta.env.VITE_CONVERSATION_PUBLIC_URL) return import.meta.env.VITE_CONVERSATION_PUBLIC_URL;
  const url = new URL(window.location.origin);
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && import.meta.env.VITE_CONVERSATION_LAN_IP) {
    url.hostname = import.meta.env.VITE_CONVERSATION_LAN_IP;
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("No hay una dirección de red local para la invitación.");
  }
  return url.origin;
}

function useRoomPolling(
  address: string | null,
  isGuest: boolean,
  guestKey: string,
  apply: (state: RoomState) => void,
  report: (message: string) => void,
  finish: () => void,
) {
  useEffect(() => {
    if (!address) return;
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
        const next = isGuest
          ? await guestRequest(address!, guestKey, undefined, signal)
          : await hostRequest<RoomState>(address!, undefined, signal);
        if (controller.signal.aborted) return;
        apply(next);
        report("");
        if (next.closed) return;
      } catch (error) {
        if (controller.signal.aborted) return;
        report(messageOf(error));
        if (error instanceof RoomError && [401, 403, 404, 410].includes(error.status)) {
          if ([404, 410].includes(error.status)) finish();
          return;
        }
      }
      timer = window.setTimeout(poll, 1000);
    }
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [address, isGuest, guestKey, apply, report, finish]);
}

class RoomError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function newestState(current: RoomState | null, next: RoomState) {
  if (current?.closed || (current && next.messages.length < current.messages.length)) return current;
  return next;
}

async function hostRequest<T>(address: string, body?: unknown, signal = AbortSignal.timeout(5000)): Promise<T> {
  const response = await authenticatedFetch(address, {
    signal, cache: "no-store",
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new RoomError(await readApiError(response, "No se pudo abrir la sala."), response.status);
  return response.json();
}

async function guestRequest(address: string, key: string, body?: unknown, signal?: AbortSignal): Promise<RoomState> {
  const headers = new Headers({ "X-Guest-Key": key });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(address, {
    headers, cache: "no-store", signal,
    method: body === undefined ? "GET" : "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new RoomError(await readApiError(response, "No se pudo abrir la sala."), response.status);
  return response.json();
}

function storedInvitation(): Invitation | null {
  try {
    const saved = sessionStorage.getItem("signlang-host-room");
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

export function useSharedConversation() {
  const [invite, setInvite] = useState(storedInvitation);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingMessage = useRef<{text: string; client_id: string} | null>(null);
  const address = invite ? path + "/" + invite.id : null;
  const acceptState = useCallback((next: RoomState) => {
    setRoom((current) => newestState(current, next));
  }, []);

  function clear() {
    sessionStorage.removeItem("signlang-host-room");
    setInvite(null);
    setRoom(null);
    setPollError("");
    setError("");
    pendingMessage.current = null;
  }

  const roomRef = useRef<RoomState | null>(null);
  roomRef.current = room;
  const finish = useCallback(() => {
    // La sala ya no existe en el servidor. Si esta pestaña nunca llegó a verla (por
    // ejemplo, una invitación guardada antes de reiniciar el backend), se descarta en
    // silencio para que vuelva a aparecer "Compartir conversación".
    if (!roomRef.current) {
      sessionStorage.removeItem("signlang-host-room");
      setInvite(null);
      setPollError("");
      return;
    }
    setRoom((current) => ({ guest_joined: false, messages: [], ...current, closed: true }));
  }, []);
  useRoomPolling(room?.closed ? null : address, false, "", acceptState, setPollError, finish);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const invitation = await hostRequest<Invitation>(path, { origin: invitationOrigin() });
      sessionStorage.setItem("signlang-host-room", JSON.stringify(invitation));
      setInvite(invitation);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  async function send(text: string) {
    if (!address || !room?.guest_joined || room.closed || busy) return false;
    const message = pendingMessage.current?.text === text
      ? pendingMessage.current : { text, client_id: randomKey() };
    pendingMessage.current = message;
    setBusy(true);
    setError("");
    try {
      acceptState(await hostRequest<RoomState>(address + "/messages", message));
      pendingMessage.current = null;
      return true;
    } catch (failure) {
      setError(messageOf(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    if (!address) return;
    setBusy(true);
    setError("");
    try {
      acceptState(await hostRequest<RoomState>(address + "/close", {}));
      setPollError("");
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  return { invite, room, error, pollError, busy, create, send, close, clear };
}

export function SharedRoomControls({ shared }: { shared: ReturnType<typeof useSharedConversation> }) {
  const { invite, room, error, pollError, busy, create, close, clear } = shared;
  return (
    <div className="sl-shared-controls">
      {!invite ? (
        <button className="tw-icon-button" type="button" onClick={create} disabled={busy}>
          Compartir conversación
        </button>
      ) : (
        <>
          <p role="status">{room?.closed ? "Conversación finalizada" : room?.guest_joined ? "Invitado conectado" : "Esperando al invitado. Conecta ambos dispositivos al mismo Wi‑Fi."}</p>
          {!room?.guest_joined && !room?.closed && (
            <div className="sl-shared-invite">
              <img src={"data:image/png;base64," + invite.qr} alt="Código QR de la sala" width="144" height="144" />
              <a href={invite.url} target="_blank" rel="noreferrer">Abrir enlace de invitación</a>
            </div>
          )}
          <button className="tw-icon-button" type="button" disabled={busy} onClick={room?.closed ? clear : close}>
            {room?.closed ? "Volver al traductor" : "Cerrar sala"}
          </button>
        </>
      )}
      {(error || pollError) && <p role="alert">{error || pollError}</p>}
    </div>
  );
}

export function GuestConversation({ id }: { id: string }) {
  const address = path + "/" + encodeURIComponent(id);
  const storageKey = "signlang-guest-" + id;
  const [access] = useState(() => {
    const key = sessionStorage.getItem(storageKey) || randomKey();
    sessionStorage.setItem(storageKey, key);
    return { key, invitation: window.location.hash.slice(1) };
  });
  const [room, setRoom] = useState<RoomState | null>(null);
  const [joined, setJoined] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const log = useRef<HTMLElement>(null);
  const pending = useRef<{text: string; client_id: string} | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const request = access.invitation
      ? guestRequest(address + "/join", access.key, { invitation: access.invitation, guest_key: access.key }, signal)
      : guestRequest(address + "/guest", access.key, undefined, signal);
    request.then((next) => {
      if (controller.signal.aborted) return;
      history.replaceState(null, "", window.location.pathname + window.location.search);
      setRoom(next);
      setJoined(true);
      setError("");
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(messageOf(failure));
    });
    return () => controller.abort();
  }, [access, address, attempt]);

  const acceptState = useCallback((next: RoomState) => {
    setRoom((current) => newestState(current, next));
  }, []);
  const finish = useCallback(() => {
    setRoom((current) => ({ guest_joined: true, messages: [], ...current, closed: true }));
  }, []);
  useRoomPolling(joined && !room?.closed ? address + "/guest" : null, true, access.key, acceptState, setPollError, finish);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [room?.messages.length, room?.closed]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text.trim() || busy || room?.closed) return;
    const message = pending.current?.text === text
      ? pending.current : { text, client_id: randomKey() };
    pending.current = message;
    setBusy(true);
    setError("");
    try {
      acceptState(await guestRequest(address + "/guest/messages", access.key, message, AbortSignal.timeout(5000)));
      setText("");
      pending.current = null;
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  const closed = Boolean(room?.closed);
  const status = closed ? "Sala cerrada" : pollError ? "Sin conexión" : joined ? "En línea" : error ? "Sin acceso" : "Conectando";

  return (
    <main className="sl-guest">
      <header className="sl-guest-header">
        <div className="sl-guest-brand" aria-hidden="true"><Hand size={24} /></div>
        <div className="sl-guest-title">
          <p>SignLang</p>
          <h1>Conversación compartida</h1>
        </div>
        <span className={joined && !closed && !pollError ? "sl-guest-status online" : "sl-guest-status"} role="status">
          <span aria-hidden="true" />{status}
        </span>
      </header>

      {joined && !closed && (error || pollError) && (
        <p className="sl-guest-alert" role="alert"><WifiOff size={17} aria-hidden="true" />{error || pollError}</p>
      )}

      <section className="sl-guest-messages" ref={log} role="log" aria-label="Mensajes de la sala">
        {!joined && (
          <div className="sl-guest-empty">
            <span className="sl-guest-illustration" aria-hidden="true">
              {error ? <WifiOff size={30} /> : <LoaderCircle className="sl-guest-spinner" size={30} />}
            </span>
            <h2>{error ? "Sala no disponible" : "Conectando con el traductor…"}</h2>
            {error && (
              <>
                <p role="alert">{error}</p>
                <button className="sl-guest-retry" type="button"
                  onClick={() => { setError(""); setAttempt((value) => value + 1); }}>
                  Volver a intentar
                </button>
              </>
            )}
          </div>
        )}
        {joined && !closed && room?.messages.length === 0 && (
          <div className="sl-guest-empty">
            <span className="sl-guest-illustration" aria-hidden="true"><MessagesSquare size={30} /></span>
            <h2>Ya estás en la sala</h2>
            <p>Aquí aparecerán las señas traducidas. Puedes responder por escrito.</p>
          </div>
        )}
        {room?.messages.map((message) => (
          <article key={message.role + message.id} className={`sl-guest-message ${message.role}`}>
            {message.role === "host" && (
              <span className="sl-guest-avatar" aria-hidden="true"><Hand size={16} /></span>
            )}
            <div className="sl-guest-message-content">
              <div className="sl-guest-message-meta">
                <strong>{message.role === "host" ? "Traductor" : "Tú"}</strong>
                <time dateTime={new Date(message.sent_at).toISOString()}>{messageTime.format(message.sent_at)}</time>
              </div>
              <p>{message.text}</p>
            </div>
          </article>
        ))}
        {closed && (
          <div className={room?.messages.length ? "sl-guest-closed" : "sl-guest-empty sl-guest-closed"}>
            <span className="sl-guest-illustration" aria-hidden="true"><LockKeyhole size={25} /></span>
            <div>
              <h2>Conversación finalizada</h2>
              <p>Esta sala ya no recibe mensajes.</p>
            </div>
          </div>
        )}
      </section>

      {joined && !closed && (
        <form className="sl-guest-composer" onSubmit={send}>
          <label className="sl-guest-sr" htmlFor="sl-guest-reply">Tu respuesta</label>
          <textarea id="sl-guest-reply" rows={1} placeholder="Escribe tu respuesta…"
            value={text} maxLength={1000} readOnly={busy}
            onChange={(event) => setText(event.target.value)} />
          <button type="submit" disabled={busy || !text.trim()} aria-label={busy ? "Enviando" : "Enviar mensaje"}>
            {busy ? <LoaderCircle size={21} className="sl-guest-spinner" aria-hidden="true" /> : <Send size={21} aria-hidden="true" />}
            <span>{busy ? "Enviando" : "Enviar"}</span>
          </button>
        </form>
      )}
    </main>
  );
}
