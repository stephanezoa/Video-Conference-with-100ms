# Video Conferencing App (100ms + Flask)

- Server creates room + room codes (Rooms v2 + Room Codes v2).
- Creator joins as **host** (default).
- Share link opens in **guest** mode (default).
- 5 minutes default, optional 10 minutes from dropdown.
- Auto-disable room at end (enabled:false).
- Host controls: remote mute/unmute, kick, end-room (needs permissions on your host role in the template).

## Run
```bash
cd backend
python -m venv .venv
source .venv/bin/activate  # mac/linux
cp .env.example .env
pip install -r requirements.txt
python app.py
```
Open http://127.0.0.1:5000
