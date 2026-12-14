#!/bin/zsh
set -eu

service_name="posture-mon/elevenlabs/api-key"
account_name="${USER:-$(id -un)}"

read -r -s "api_key?Paste the restricted ElevenLabs API key (input is hidden): "
printf '\n'

if [[ -z "$api_key" ]]; then
  printf 'No key entered. Nothing changed.\n'
  exit 1
fi

/usr/bin/security add-generic-password -U -a "$account_name" -s "$service_name" -w "$api_key" >/dev/null
unset api_key
printf 'ElevenLabs key stored in macOS Keychain as %s.\n' "$service_name"
