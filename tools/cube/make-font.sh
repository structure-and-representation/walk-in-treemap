#!/bin/sh
# フォントは立方体の版と平屋の版で1つにまとめた（docs/fonts/）。作り方は tools/font/make-font.sh。
exec sh "$(dirname "$0")/../font/make-font.sh"
