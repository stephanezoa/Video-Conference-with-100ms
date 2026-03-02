# Video Conferencing App (Flask + 100ms)

Application web de visioconférence avec:
- un backend **Flask** qui pilote l'API 100ms,
- un frontend statique servi par Flask,
- une logique de session (durée 5/10 min, auto-fin, fin manuelle).

Le backend crée les rooms, génère les room codes (`host`/`guest`), et expose des routes API simples pour piloter un appel.

## Fonctionnalités
- Création de room 100ms depuis le backend
- Génération et récupération de room codes par rôle
- Fin de room manuelle (`/api/end`)
- Arrêt automatique à la fin de la durée de session
- Monitoring des sessions (`/api/sessions`, `/api/session/<room_id>`)
- Endpoint de santé (`/health`)

## Structure du projet
```text
Video-Conferencing-App/
├── backend/
│   ├── __init__.py
│   ├── app.py
│   ├── requirements.txt
│   ├── .env.example
│   └── tests/
│       └── test_app.py
├── frontend/
│   ├── templates/
│   │   └── index.html
│   └── static/
│       ├── app.js
│       ├── style.css
│       └── vendor/
└── script.sh
```

## Prérequis
- Python 3.10+
- Identifiants 100ms:
  - `HMS_MANAGEMENT_TOKEN`
  - `HMS_TEMPLATE_ID`

## Configuration
Copier puis éditer les variables d'environnement:

```bash
cp backend/.env.example backend/.env
```

Exemple `backend/.env`:

```env
HMS_MANAGEMENT_TOKEN=...
HMS_TEMPLATE_ID=...
HMS_REGION=eu
DEFAULT_DURATION_MINUTES=5
WARNING_LAST_SECONDS=120
FLASK_HOST=127.0.0.1
FLASK_PORT=5000
FLASK_DEBUG=1
```

## Démarrage rapide (automatique)
Le script installe les dépendances, exécute les tests unitaires, puis démarre Flask.

```bash
chmod +x script.sh
./script.sh
```

URL locale: `http://127.0.0.1:5000`

## Démarrage manuel
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

## Tests unitaires
Depuis la racine du projet:

```bash
source backend/.venv/bin/activate
python -m unittest discover -s backend/tests -v
```

## Flux recommandé d'utilisation
1. Créer une session via `POST /api/create_session`.
2. Récupérer les `role_codes` (`host`, `guest`) dans la réponse.
3. Repartager le code/lien guest aux participants.
4. Vérifier l'état global via `GET /api/sessions`.
5. Vérifier une session précise via `GET /api/session/<room_id>`.
6. Optionnel: relire les codes via `GET /api/room_codes/<room_id>`.
7. Terminer manuellement via `POST /api/end` ou laisser l'auto-fin agir.

## Routes backend détaillées

### 1) `GET /`
Sert l'interface web (`frontend/templates/index.html`).

Réponse:
- `200 OK` + HTML

Exemple:
```bash
curl -i http://127.0.0.1:5000/
```

### 2) `GET /health`
Vérifie que le backend est vivant.

Exemple:
```bash
curl http://127.0.0.1:5000/health
```

Exemple JSON complet:
```json
{
  "ok": true
}
```

### 3) `POST /api/create_session`
Crée une room 100ms, génère les codes de rôle et enregistre la session en mémoire.

Body JSON (optionnel):
```json
{
  "room_name": "demo-room",
  "description": "daily meeting",
  "duration_minutes": 5
}
```

Règles:
- `duration_minutes` autorisé: `5` ou `10`
- si invalide/absent: fallback sur `DEFAULT_DURATION_MINUTES`
- si `room_name` absent: nom auto `video-room-<timestamp>`

Exemple:
```bash
curl -X POST http://127.0.0.1:5000/api/create_session \
  -H "Content-Type: application/json" \
  -d '{"room_name":"demo-room","description":"meeting","duration_minutes":5}'
```

Exemple JSON complet (succès 200):
```json
{
  "room": {
    "id": "67c3d1f0e5a4a35f96f7b111",
    "name": "demo-room",
    "enabled": true,
    "template_id": "69a2b4c26236da36a7d8bed4"
  },
  "room_codes": [
    {
      "id": "code_1",
      "role": "host",
      "code": "abc-host-123"
    },
    {
      "id": "code_2",
      "role": "guest",
      "code": "abc-guest-456"
    }
  ],
  "role_codes": {
    "host": "abc-host-123",
    "guest": "abc-guest-456"
  },
  "session": {
    "room_id": "67c3d1f0e5a4a35f96f7b111",
    "room_name": "demo-room",
    "created_at": 1700000000,
    "ends_at": 1700000300,
    "duration_seconds": 300,
    "warning_last_seconds": 120,
    "ended": false
  }
}
```

Exemple JSON complet (erreur 400):
```json
{
  "error": "missing_template_id",
  "message": "HMS_TEMPLATE_ID is missing in .env"
}
```

### 4) `GET /api/room_codes/<room_id>`
Récupère les room codes pour une room existante.

Exemple:
```bash
curl http://127.0.0.1:5000/api/room_codes/67c3d1f0e5a4a35f96f7b111
```

Exemple JSON complet (succès 200):
```json
{
  "room_id": "67c3d1f0e5a4a35f96f7b111",
  "room_codes": [
    {
      "id": "code_1",
      "role": "host",
      "code": "abc-host-123"
    },
    {
      "id": "code_2",
      "role": "guest",
      "code": "abc-guest-456"
    }
  ],
  "role_codes": {
    "host": "abc-host-123",
    "guest": "abc-guest-456"
  }
}
```

Exemple JSON complet (erreur API 100ms):
```json
{
  "error": "100ms_get_room_codes_failed",
  "status": 502,
  "body": {
    "message": "upstream error"
  }
}
```

### 5) `POST /api/end`
Désactive une room (`enabled=false`) et marque la session locale comme terminée.

Body JSON:
```json
{
  "room_id": "67c3d1f0e5a4a35f96f7b111"
}
```

Exemple:
```bash
curl -X POST http://127.0.0.1:5000/api/end \
  -H "Content-Type: application/json" \
  -d '{"room_id":"67c3d1f0e5a4a35f96f7b111"}'
```

Exemple JSON complet (succès 200):
```json
{
  "ok": true,
  "disabled_room": {
    "id": "67c3d1f0e5a4a35f96f7b111",
    "enabled": false
  }
}
```

Exemple JSON complet (déjà terminée 200):
```json
{
  "ok": true,
  "already_ended": true
}
```

Exemple JSON complet (erreur 400):
```json
{
  "error": "room_id_required"
}
```

### 6) `GET /api/sessions`
Liste toutes les sessions connues en mémoire (`SESSIONS`).

Utilité:
- monitoring simple côté dashboard,
- debug rapide des durées et états.

Exemple:
```bash
curl http://127.0.0.1:5000/api/sessions
```

Exemple JSON complet:
```json
{
  "count": 2,
  "sessions": [
    {
      "room_id": "room_b",
      "room_name": "Design review",
      "created_at": 1700000100,
      "ends_at": 1700000400,
      "duration_seconds": 300,
      "warning_last_seconds": 120,
      "ended": false,
      "remaining_seconds": 200,
      "status": "running"
    },
    {
      "room_id": "room_a",
      "room_name": "Daily sync",
      "created_at": 1700000000,
      "ends_at": 1700000300,
      "duration_seconds": 300,
      "warning_last_seconds": 120,
      "ended": true,
      "ended_at": 1700000200,
      "remaining_seconds": 0,
      "status": "ended"
    }
  ]
}
```

### 7) `GET /api/session/<room_id>`
Retourne le détail d'une session locale avec son état courant.

Exemple:
```bash
curl http://127.0.0.1:5000/api/session/room_b
```

Exemple JSON complet (succès 200):
```json
{
  "session": {
    "room_id": "room_b",
    "room_name": "Design review",
    "created_at": 1700000100,
    "ends_at": 1700000400,
    "duration_seconds": 300,
    "warning_last_seconds": 120,
    "ended": false,
    "remaining_seconds": 200,
    "status": "running"
  }
}
```

Exemple JSON complet (not found 404):
```json
{
  "error": "session_not_found",
  "room_id": "room_xyz"
}
```

### 8) `GET /favicon.ico`
Réponse vide pour éviter un warning navigateur.

Réponse:
- `204 No Content`

## Gestion de session (important)
- Les sessions sont stockées en mémoire dans `SESSIONS`.
- Après création, un thread planifie l'auto-désactivation à `duration_seconds`.
- Les endpoints `/api/sessions` et `/api/session/<room_id>` lisent cet état local.

Conséquences:
- en redémarrant le serveur, l'état mémoire est perdu;
- pour la production, prévoir Redis/DB + workers robustes.

## Dépannage rapide
- Erreur `missing_template_id`: vérifier `backend/.env`.
- Erreur auth 100ms: vérifier `HMS_MANAGEMENT_TOKEN`.
- Port occupé: changer `FLASK_PORT`.
- Test local rapide:
```bash
curl http://127.0.0.1:5000/health
```
