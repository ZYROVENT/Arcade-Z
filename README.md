# Servidor Multijugador — Justice Rivals 3D (Render + Supabase)

Este paquete contiene el servidor WebSocket autoritativo y el esquema SQL completo para cuentas, clanes, banco de clan, mapas del editor 3D y salas de hasta 16 jugadores.

---

## Paso 1: Crear Base de Datos en Supabase (SQL)

1. Crea un proyecto gratuito en **Supabase** (`https://supabase.com`).
2. Ve a **SQL Editor -> New query**.
3. Pega todo el contenido de **`justice-rivals.sql`** (raíz del proyecto) y pulsa **Run**.
   Esto crea automáticamente:
   - `profiles` (cuentas de usuario vinculadas a `auth.users`, dinero, nivel, XP, kills, armas, cosméticos y clan activo)
   - `clans`, `clan_members`, `clan_bank_logs` (con los 4 clanes oficiales precargados: `SWAT`, `SIND`, `APEX`, `AERO`)
   - `custom_maps` (mapas del Editor 3D; solo las cuentas con `profiles.is_admin = true` pueden crearlos o editarlos)
   - `game_rooms`, `match_history`, `match_players`
   - Políticas **RLS** seguras y funciones **RPC** (`create_clan`, `join_clan`, `leave_clan`, `deposit_clan_cash`, `purchase_weapon`, `record_player_match`).

---

## Paso 2: Publicar el Servidor en Render.com

1. Sube esta carpeta (o conecta el repo de GitHub con este ZIP) a **Render** -> **New + -> Web Service**.
   - **Runtime**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/health`
2. En **Environment Variables** de Render configura:
   - `SUPABASE_URL` = `https://qsphgeqwlhipxhansvlg.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY` = Tu llave `service_role` de Supabase (Project Settings -> API -> `service_role`, solo en el servidor)
   - `ALLOWED_ORIGINS` = URL de tu juego publicado (ej. `https://ais-pre-kkmkus463qinvy47rvui7z-607030463811.us-east1.run.app,http://localhost:3000`)
3. Pulsa **Deploy Web Service**.

---

## Endpoints Disponibles

- `GET /health` -> Estado del servidor, salas activas y jugadores en línea
- `GET /api/rooms` -> Lista de salas de 8, 12 y 16 jugadores
- `POST /api/rooms` -> Crear sala personalizada o con mapa del Editor 3D
- `GET /api/clans` -> Ranking de clanes desde Supabase
- `GET /api/leaderboard` -> Top jugadores desde Supabase
- `GET /api/maps` -> Mapas públicos del Editor 3D
- `GET /api/me` -> Perfil del jugador autenticado (`Authorization: Bearer <supabase_jwt>`)
- `WSS /ws` -> Canal WebSocket de 20 Hz para movimiento, disparos, vehículos, atracos y chat
