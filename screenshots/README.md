# Screenshots & Demo Backup Folder

During automated verification in this environment, live browser screenshots could not be captured via Chrome DevTools because Chrome remote debugging (`DevToolsActivePort`) was not active on the host.

Live end-to-end HTTP verification through the Vite dev proxy (`http://localhost:5173` -> `http://localhost:5000`) passed for frontend HTML/SVG delivery, `/api/purchase` (`200` then `429`), `/api/dashboard`, `/api/sliding-window-state`, `/api/logs`, and `/api/benchmarks`.

Before your SNIST expo evaluation, start the backend and frontend locally, open `http://localhost:5173`, and save:
1. `home-buy-now.png` (showing accepted HTTP `200` and blocked HTTP `429` messages)
2. `simulator-results.png`
3. `sliding-window-live.png`
4. `algorithm-comparison.png`
5. A 3-4 minute backup screen recording (`demo-backup.mp4`)
