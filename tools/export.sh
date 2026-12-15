#!/bin/sh
# Render standalone practice mixes from the original-key buses.
set -eu
folder=${1:-build/session}
out=${2:-dist}
name=${3:-Session}
semitones=${4:-0}
mkdir -p "$out"
for version in practice no-guitar; do
    source="$folder/$version.wav"
    if [ "$semitones" != 0 ]; then
        rubberband -q -3 --centre-focus -p "$semitones" "$source" "$folder/$version-shifted.wav"
        source="$folder/$version-shifted.wav"
    fi
    ffmpeg -nostdin -v error -y -i "$source" -af 'loudnorm=I=-16:TP=-1.8:LRA=11' \
        -ar 44100 -c:a libmp3lame -b:a 256k -metadata title="$name ($version)" "$out/$name-$version.mp3"
done
