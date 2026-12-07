import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { AuthUser } from "@lidar-mapper/shared";
import { ApiError, apiGetMe, apiLogin } from "../lib/api";

interface AuthState {
  token: string | null;
  user: AuthUser | null;
  isLoading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  checkSession: () => Promise<void>;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "No se pudo completar la autenticación.";
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      token: null,
      user: null,
      isLoading: false,
      error: null,

      login: async (email: string, password: string): Promise<boolean> => {
        set({ isLoading: true, error: null });

        try {
          const response = await apiLogin({ email, password });
          set({
            token: response.token,
            user: response.user,
            isLoading: false,
            error: null,
          });
          return true;
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: getErrorMessage(error),
          });
          return false;
        }
      },

      logout: (): void => {
        set({
          token: null,
          user: null,
          isLoading: false,
          error: null,
        });
      },

      checkSession: async (): Promise<void> => {
        const { token } = get();
        if (!token) {
          return;
        }

        set({ isLoading: true, error: null });

        try {
          const user = await apiGetMe(token);
          set({
            user,
            isLoading: false,
            error: null,
          });
        } catch (error: unknown) {
          if (error instanceof ApiError && error.status === 401) {
            set({
              token: null,
              user: null,
              isLoading: false,
              error: null,
            });
            return;
          }

          set({
            isLoading: false,
            error: getErrorMessage(error),
          });
        }
      },
    }),
    {
      name: "lidar_mapper_auth",
      partialize: (state) => ({
        token: state.token,
        user: state.user,
      }),
    },
  ),
);
