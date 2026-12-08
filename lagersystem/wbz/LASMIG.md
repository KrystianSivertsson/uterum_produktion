# WBZ-simuleringen (Träfräs bearbetning)

Tvillingen och den egna styrningen för Weinmann WBZ160/13. Källan är homag-styrning på Krystians dator; den här
katalogen skrivs över av `node scripts/till-lagersystem.mjs` där, ändra inte här.

Lagret (server.js, "WBZ-SIMULERINGEN") startar `src/server/main.ts` vid behov på 127.0.0.1:3029 och proxar
`/wbz/*`. Node kör TypeScript direkt (Node 22: `--experimental-strip-types`).

3D-modellerna (HOMAG:s delar) är inte med här: modeller.json listar dem (namn, storlek, sha256) och
`node scripts/modeller-till-lagret.mjs` i homag-styrning laddar upp dem till lagret efter utrullningen.
