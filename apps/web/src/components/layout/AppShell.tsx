import { NavLink, Outlet } from "react-router-dom";
import { Box, LayoutGrid, LogOut, Map, Radar } from "lucide-react";
import { useAuthStore } from "../../store/auth-store";

const navLinkBase =
  "inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors";
const navLinkIdle = "text-slate-300 hover:bg-slate-800 hover:text-cyan-300";
const navLinkActive = "bg-slate-800 text-cyan-400 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.25)]";

export function AppShell() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="fixed inset-x-0 top-0 z-40 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1800px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
                <Radar className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="leading-tight">
                <p className="text-sm font-semibold tracking-wide text-slate-100">
                  LidarMapper
                </p>
                <p className="text-[11px] uppercase tracking-[0.18em] text-slate-500">
                  Plataforma 3D · Y-up · 1u = 1m
                </p>
              </div>
            </div>

            <nav className="hidden items-center gap-1 md:flex" aria-label="Navegación principal">
              <NavLink
                to="/"
                end
                className={({ isActive }) =>
                  `${navLinkBase} ${isActive ? navLinkActive : navLinkIdle}`
                }
              >
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                <span>Catálogo 3D</span>
              </NavLink>
              <NavLink
                to="/map"
                className={({ isActive }) =>
                  `${navLinkBase} ${isActive ? navLinkActive : navLinkIdle}`
                }
              >
                <Map className="h-4 w-4" aria-hidden="true" />
                <span>Mapa GPS 2D</span>
              </NavLink>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 rounded-md border border-slate-800 bg-slate-900/60 px-3 py-1.5 sm:flex">
              <Box className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <div className="min-w-0">
                <p className="max-w-[220px] truncate text-xs font-medium text-slate-200">
                  {user?.email ?? "Usuario"}
                </p>
                <p className="text-[10px] uppercase tracking-wider text-slate-500">
                  {user?.role ?? "—"}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
              title="Cerrar sesión"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Salir</span>
            </button>
          </div>
        </div>

        {/* Navegación móvil */}
        <nav
          className="flex items-center gap-1 border-t border-slate-800/80 px-4 py-2 md:hidden"
          aria-label="Navegación principal móvil"
        >
          <NavLink
            to="/"
            end
            className={({ isActive }) =>
              `${navLinkBase} flex-1 justify-center ${isActive ? navLinkActive : navLinkIdle}`
            }
          >
            <LayoutGrid className="h-4 w-4" aria-hidden="true" />
            <span>Catálogo 3D</span>
          </NavLink>
          <NavLink
            to="/map"
            className={({ isActive }) =>
              `${navLinkBase} flex-1 justify-center ${isActive ? navLinkActive : navLinkIdle}`
            }
          >
            <Map className="h-4 w-4" aria-hidden="true" />
            <span>Mapa GPS 2D</span>
          </NavLink>
        </nav>
      </header>

      <main className="mx-auto max-w-[1800px] px-4 pb-8 pt-28 sm:px-6 md:pt-20">
        <Outlet />
      </main>
    </div>
  );
}
