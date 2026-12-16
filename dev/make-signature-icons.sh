#!/usr/bin/env bash
# Regenerates web/img/signature/{sq,ci}-<network>.png, the social icons that email signatures link to (served at
# /sig/icons/<name>). Each is 96x96 with a transparent outside, so it stays sharp when a mail client shows it at 24x24.
# Needs rsvg-convert (brew install librsvg). The glyphs are drawn here by hand; nothing is downloaded.
set -euo pipefail

out="$(cd "$(dirname "$0")/.." && pwd)/web/img/signature"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"

# Brand colour (or a gradient reference) of each network.
brand() {
  case "$1" in
    linkedin) echo '#0A66C2' ;;
    facebook) echo '#1877F2' ;;
    instagram) echo 'url(#g)' ;;
    youtube) echo '#FF0000' ;;
    *) echo '#000000' ;;
  esac
}

# White glyph of each network, drawn in a 96x96 box and centred on it.
glyph() {
  case "$1" in
    linkedin)
      echo '<g fill="#fff" transform="translate(-5 1)"><circle cx="34" cy="33" r="5.5"/><rect x="29" y="42" width="10" height="24"/><path d="M45 42H55V46C57.5 43 61 41 65 41C73 41 77 46 77 54V66H67V55C67 51 65 49 62 49C58 49 55 51 55 55V66H45Z"/></g>' ;;
    facebook)
      echo '<path fill="#fff" d="M52 71V50H59L60.5 41H52V36C52 33 53.5 31.5 57 31.5H61V23.5C59 23.2 56.5 23 54 23C47 23 43 27 43 34.5V41H36V50H43V71Z"/>' ;;
    instagram)
      echo '<g fill="none" stroke="#fff" stroke-width="5.5"><rect x="26" y="26" width="44" height="44" rx="13"/><circle cx="48" cy="48" r="10.5"/></g><circle cx="60" cy="36" r="3.4" fill="#fff"/>' ;;
    x)
      echo '<path fill="#fff" d="M25 24H40L71 72H56Z"/><path d="M69 23L27 73" stroke="#000" stroke-width="11" stroke-linecap="butt"/><path d="M69 23L27 73" stroke="#fff" stroke-width="5.5" stroke-linecap="butt"/>' ;;
    tiktok)
      echo '<g fill="none" stroke="#fff" stroke-width="8" transform="translate(-6 0)"><circle cx="45" cy="63" r="9.5"/><path d="M55 26V63"/><path d="M55 26C56 35 62 40 70 40"/></g>' ;;
    youtube)
      echo '<rect x="17" y="27" width="62" height="42" rx="12" fill="#fff"/><path d="M40 37V59L60 48Z" fill="#FF0000"/>' ;;
  esac
}

for network in linkedin facebook instagram x tiktok youtube; do
  for shape in sq ci; do
    if [ "$shape" = sq ]; then
      body="<rect width=\"96\" height=\"96\" rx=\"21\" fill=\"$(brand "$network")\"/>"
    else
      body="<circle cx=\"48\" cy=\"48\" r=\"48\" fill=\"$(brand "$network")\"/>"
    fi
    defs=''
    if [ "$network" = instagram ]; then
      defs='<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="8" y1="96" x2="88" y2="0"><stop offset="0" stop-color="#FEDA75"/><stop offset=".25" stop-color="#FA7E1E"/><stop offset=".5" stop-color="#D62976"/><stop offset=".75" stop-color="#962FBF"/><stop offset="1" stop-color="#4F5BD5"/></linearGradient></defs>'
    fi
    # The circle is smaller than the square, so its glyph is drawn at 85% around the centre to stay clear of the edge.
    g="$(glyph "$network")"
    if [ "$shape" = ci ]; then g="<g transform=\"translate(7.2 7.2) scale(.85)\">$g</g>"; fi
    printf '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">%s%s%s</svg>\n' "$defs" "$body" "$g" > "$work/$shape-$network.svg"
    rsvg-convert -w 96 -h 96 "$work/$shape-$network.svg" -o "$out/$shape-$network.png"
  done
done
