#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
fqbn='esp32:esp32:esp32s3:FlashSize=16M,FlashMode=dio,PSRAM=opi,USBMode=hwcdc,CDCOnBoot=cdc,UploadMode=default,PartitionScheme=app3M_fat9M_16MB'
# Arduino uses the sketch's partitions.csv (LittleFS), overriding the menu's FATFS table.
arduino-cli compile --fqbn "$fqbn" --jobs 5 --output-dir out-s3 source/Twitch_LED_S3
