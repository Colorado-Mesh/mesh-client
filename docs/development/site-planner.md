# Site / coverage planner (WS7)

Map **Site plan** tool: place LoRa sites, tune SF/BW/TX, preview FSPL coverage rings, persist as GeoJSON map overlays, and **Plan link** into the terrain LOS profile.

Assumptions: free-space path loss, typical LoRa sensitivity tables, 6 dB implementation margin; rings are hints only. See `src/shared/sitePlanner/linkBudget.ts`.
