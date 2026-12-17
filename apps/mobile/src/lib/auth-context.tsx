import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { setRecordingOwner } from "./glasses/episode-storage";

import {
  ApiError,
  cachedUser,
  cacheUser,
  fetchMe,
  getToken,
  login as apiLogin,
  logout as apiLogout,
  signup as apiSignup,
  type Role,
  type SafeUser,
} from "./api";

interface AuthState {
  user: SafeUser | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string, role: Role) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SafeUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // Saved recordings are listed per account (see episode-storage).
  setRecordingOwner(user?.id ?? null);

  async function refresh() {
    const token = await getToken();
    if (!token) {
      setUser(null);
      return;
    }
    try {
      const me = await fetchMe();
      setUser(me);
      await cacheUser(me);
    } catch (e) {
      // Only a rejected token signs the collector out. Offline or a server
      // hiccup keeps them in with the last known account.
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setUser(null);
        await cacheUser(null);
      } else {
        setUser(await cachedUser());
      }
    }
  }

  useEffect(() => {
    // Deferred a tick so no state is set synchronously inside the effect.
    Promise.resolve()
      .then(refresh)
      .finally(() => setIsLoading(false));
  }, []);

  async function login(email: string, password: string) {
    const loggedInUser = await apiLogin(email, password);
    setUser(loggedInUser);
    await cacheUser(loggedInUser);
  }

  async function signup(name: string, email: string, password: string, role: Role) {
    const newUser = await apiSignup(name, email, password, role);
    setUser(newUser);
    await cacheUser(newUser);
  }

  async function logout() {
    await apiLogout();
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, isLoading, login, signup, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
