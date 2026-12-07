# DriveUp frontend

Read ../AGENTS.md and HANDOFF.md. React 19, Vite 8, TypeScript and Tailwind CSS 4.
Use pnpm install --frozen-lockfile, pnpm check and the relevant qa scripts.
Do not put API keys or team codes in VITE_ variables or browser code.
Preserve mock/native distinctions and the existing backend contract.
NativeMap reserves geometry for the Android map; do not draw mock routes as real paths.
Use Prettier for code formatting. Browser defaults to 127.0.0.1:5173.
