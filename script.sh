#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
VENV_DIR="$BACKEND_DIR/.venv"

if [ ! -d "$VENV_DIR" ]; then
  python3 -m venv "$VENV_DIR"
fi

# shellcheck disable=SC1091
source "$VENV_DIR/bin/activate"

python -m pip install --upgrade pip
pip install -r "$BACKEND_DIR/requirements.txt"

if [ ! -f "$BACKEND_DIR/.env" ]; then
  cp "$BACKEND_DIR/.env.example" "$BACKEND_DIR/.env"
  echo "Fichier backend/.env créé depuis .env.example."
  echo "Pensez à renseigner HMS_MANAGEMENT_TOKEN et HMS_TEMPLATE_ID avant un usage réel."
fi

echo "Exécution des tests unitaires..."
python -m unittest discover -s "$BACKEND_DIR/tests" -v

echo "Démarrage du serveur Flask..."
cd "$BACKEND_DIR"
python app.py
