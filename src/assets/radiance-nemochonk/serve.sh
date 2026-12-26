#!/bin/bash
# Radiance (PR non fusionnée) DANS la bulle, sans réseau : il n'écoute que sur la boucle locale de la
# bulle. Ce relais la rend joignable par un socket Unix, que Harn relie au port habituel (startRelay).
# $1 : le socket ; $2 : le port dans la bulle ; $3… : le serveur et ses arguments.
socket=$1; port=$2; shift 2
/usr/bin/python3 -I "$(dirname "$0")/relay.py" "$socket" "$port" &
exec "$@"
