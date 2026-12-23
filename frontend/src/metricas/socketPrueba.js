import { createContext, createElement, useContext, useMemo } from "react";

const SocketContext = createContext(null);

export function SocketProvider({ children, initialUsuarioId = "usuario-prueba" }) {
  const value = useMemo(
    () => ({
      usuarioId: initialUsuarioId,
      connected: false,
      subscribe: () => () => {},
      getSocket: () => null,
    }),
    [initialUsuarioId]
  );
  return createElement(SocketContext.Provider, { value }, children);
}

export function useSocket() {
  return useContext(SocketContext);
}
