# Site / coverage planner (WS7)

Map **Site plan** tool: place LoRa sites, tune SF/BW/TX, preview FSPL coverage rings, persist as GeoJSON map overlays, and **Plan link** into the terrain LOS profile.

Assumptions: free-space path loss, typical LoRa sensitivity tables, 6 dB implementation margin; rings are hints only. The ring radius is also capped at the radio horizon between two antennas at the site's height over a smooth 4/3 earth (d km is about 4.12 x (sqrt(h1 m) + sqrt(h2 m)); 2 m gives about 11.7 km, 30 m about 45 km) and at 50 km. See `src/shared/sitePlanner/linkBudget.ts`.
