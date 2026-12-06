import { io, Socket } from 'socket.io-client';
import { ensureFreshToken, getToken, onAuthChange, refresh } from './auth';

let socket: Socket | null = null;
let stopWatchingAuth: (() => void) | null = null;

/** Keep live terminals connected through token rotation; renew before handshakes. */
export function getSocket(): Socket {
  if (!socket) {
    let handshakeToken: string | null = null;
    let lastConnectToken: string | null = null;
    let lastRefreshToken: string | null = null;
    let authRetryUsed = false;
    let needsAuthRecovery = false;
    let recoveringAuth = false;
    const current = io('/', {
      auth: (cb: (data: Record<string, unknown>) => void) => {
        void ensureFreshToken().then(token => {
          if (socket !== current) return;
          handshakeToken = token;
          lastConnectToken = token;
          cb({ token: token ?? '' });
        });
      },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
    });
    socket = current;

    const reconnectWith = (token: string) => {
      if (socket !== current || current.connected || token === lastConnectToken) return;
      lastConnectToken = token;
      current.connect();
    };
    const renewConnectedSocket = (token: string) => {
      if (socket !== current || !current.connected || token === lastRefreshToken) return;
      lastRefreshToken = token;
      // The server accepts only a valid JWT from this socket's original family,
      // then extends its expiry timer without tearing down terminals or logs.
      current.emit('auth:refresh', { token });
    };
    const recoverAuth = async () => {
      if (authRetryUsed || socket !== current) return;
      authRetryUsed = true;
      recoveringAuth = true;
      try {
        const latestToken = getToken();
        const token = latestToken && latestToken !== handshakeToken ? latestToken : await refresh();
        if (socket === current && token && token !== handshakeToken) reconnectWith(token);
      } finally {
        recoveringAuth = false;
      }
    };
    current.on('connect', () => {
      authRetryUsed = false;
      needsAuthRecovery = false;
      lastRefreshToken = handshakeToken;
      const latestToken = getToken();
      if (latestToken) renewConnectedSocket(latestToken);
    });
    current.on('connect_error', error => {
      if (error.message === 'No token' || error.message === 'Invalid token') {
        needsAuthRecovery = true;
        void recoverAuth();
      }
    });
    current.on('disconnect', reason => {
      // Socket.IO does not reconnect automatically after a server disconnect.
      // If renewal is temporarily unavailable, a later token rotation resumes it.
      if (reason === 'io server disconnect') {
        needsAuthRecovery = true;
        void recoverAuth();
      }
    });
    stopWatchingAuth = onAuthChange(token => {
      if (!token) { disconnectSocket(); return; }
      if (current.connected) renewConnectedSocket(token);
      else if (needsAuthRecovery && !recoveringAuth) reconnectWith(token);
    });
  }
  return socket;
}

export function disconnectSocket() {
  stopWatchingAuth?.();
  stopWatchingAuth = null;
  if (socket) {
    const current = socket;
    socket = null;
    current.disconnect();
  }
}
