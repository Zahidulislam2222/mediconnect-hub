import { useEffect, useRef, useState } from "react";
import settings from "@/config/chat-connection.json";
import { HttpResponseError } from "@/lib/api";
import { authorizedSocket } from "@/lib/socket-ticket";

/** live: new messages are announced and nothing was missed. open: the service answers, but one of the two is not certain. */
export type ChatConnection = "connecting" | "open" | "live" | "offline";
export interface PushedMessage { type: "message"; messageId?: string; senderId: string; text?: string; timestamp: string }

const TOO_MANY_REQUESTS = 429;
const isPushedMessage = (data: any): data is PushedMessage => data?.type === "message" && typeof data.senderId === "string" && typeof data.timestamp === "string";
const retryAfter = (tries: number) => settings.retrySeconds[Math.min(tries, settings.retrySeconds.length - 1)];
const longestRetry = settings.retrySeconds[settings.retrySeconds.length - 1];

/**
 * The connection over which the chat service announces new messages to this person. The gateway closes it after ten quiet
 * minutes and after two hours at the latest, so it is opened again, each time with a new single-use ticket. A computer that
 * slept or changed its network gets no word of the end, so that is watched for as well (`quietSeconds` is longer than the
 * gateway keeps a quiet connection). What was announced meanwhile is not repeated: `onOpen` reads what was missed and
 * answers whether that worked; only then is the connection called live.
 */
export function useChatConnection(userId: string | undefined, handlers: { onMessage: (message: PushedMessage) => void; onOpen: () => Promise<boolean> }): ChatConnection {
  const [state, setState] = useState<ChatConnection>("offline");
  const current = useRef(handlers);
  current.current = handlers;

  useEffect(() => {
    if (!userId) return;
    let gone = false;
    let socket: WebSocket | undefined;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let reading: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let openedAt = 0;
    let heardAt = 0;
    let lookedAt = Date.now();

    /** Spread, so that everybody does not come back in the same second after a fault. */
    const connectIn = (seconds: number) => {
      clearTimeout(retry);
      retry = setTimeout(() => void connect(), seconds * 1000 * (1 + Math.random() * settings.retrySpread));
    };
    /** Ends what is there. True: the connection had held, so its end is no fault and earlier faults no longer count. */
    const leave = (): boolean => {
      const held = openedAt > 0 && Date.now() - openedAt >= settings.stableSeconds * 1000;
      if (held) failures = 0;
      openedAt = 0;
      attempt++;
      clearTimeout(reading);
      const old = socket;
      socket = undefined;
      if (!old) return held;
      old.onopen = old.onclose = old.onmessage = null;
      if (old.readyState <= WebSocket.OPEN) old.close();
      return held;
    };
    /** A few tries; after that the page keeps saying that messages may be missing, until the next opening. */
    const readMissed = async (mine: WebSocket, tries = 0) => {
      const complete = await current.current.onOpen().catch(() => false);
      if (gone || mine !== socket) return;
      setState(complete ? "live" : "open");
      if (!complete && tries < settings.retrySeconds.length) reading = setTimeout(() => void readMissed(mine, tries + 1), retryAfter(tries) * 1000);
    };
    const connect = async () => {
      leave();
      const mine = attempt;
      try {
        const { url, push } = await authorizedSocket();
        if (gone || mine !== attempt) return;
        if (!push) return setState("open"); // Nothing would ever be announced over a connection.
        const opening = new WebSocket(url);
        socket = opening;
        opening.onopen = () => {
          openedAt = heardAt = Date.now();
          void readMissed(opening);
        };
        // Also called when the connection could not be opened at all.
        opening.onclose = () => {
          // The ordinary end after a quiet while is repaired before anybody is told; a connection that does not hold is a failure.
          if (!leave()) setState("offline");
          connectIn(retryAfter(failures++));
        };
        opening.onmessage = event => {
          heardAt = Date.now();
          let data: unknown;
          try { data = JSON.parse(event.data); } catch { return; }
          if (isPushedMessage(data)) current.current.onMessage(data);
        };
      } catch (error) {
        if (gone || mine !== attempt) return;
        setState("offline");
        const status = error instanceof HttpResponseError ? error.status : undefined;
        // A refusal can be a sign-in that could not be renewed for a moment, so it is asked again, but rarely.
        if (status === 401 || status === 403) connectIn(settings.refusedRetrySeconds);
        else connectIn(status === TOO_MANY_REQUESTS ? longestRetry : retryAfter(failures++));
      }
    };
    const renew = () => { leave(); setState("connecting"); connectIn(settings.retrySeconds[0]); };
    const lost = () => { leave(); clearTimeout(retry); setState("offline"); };
    const watch = setInterval(() => {
      const now = Date.now();
      const slept = now - lookedAt > settings.watchSeconds * 3 * 1000;
      lookedAt = now;
      if (socket && (slept || (openedAt && now - heardAt > settings.quietSeconds * 1000))) renew();
    }, settings.watchSeconds * 1000);

    window.addEventListener("online", renew);
    window.addEventListener("offline", lost);
    setState("connecting");
    void connect();
    return () => {
      gone = true;
      leave();
      clearTimeout(retry);
      clearInterval(watch);
      window.removeEventListener("online", renew);
      window.removeEventListener("offline", lost);
    };
  }, [userId]);
  return state;
}
