#!/bin/sh
# Compila x264 y su enlace con la app (x264.c) como biblioteca de Android.
# Uso: ANDROID_NDK_HOME=... ./compilar.sh carpeta-de-x264 [arm64-v8a|x86_64]
set -e
aqui=$(cd "$(dirname "$0")" && pwd)
fuente=$(cd "$1" && pwd)
abi=${2:-arm64-v8a}
bin=$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin
case $abi in
  arm64-v8a) host=aarch64-linux; tri=aarch64-linux-android ;;
  x86_64) host=x86_64-linux; tri=x86_64-linux-android ;;
esac
export CC=$bin/${tri}29-clang
[ $abi = arm64-v8a ] && export AS=$CC || export AS=nasm
obra=$(mktemp -d)
cd "$obra"
"$fuente/configure" --host=$host --cross-prefix="$bin/llvm-" --sysroot="$bin/../sysroot" --prefix="$obra/listo" \
  --enable-static --enable-pic --disable-cli --disable-opencl --bit-depth=8 --chroma-format=420 --disable-interlaced \
  --extra-cflags="-O3" >/dev/null
make -s -j4 install-lib-static >/dev/null
sal=$aqui/../app/src/main/jniLibs/$abi
mkdir -p "$sal"
$CC -O3 -fPIC -shared -Wall -Wl,-z,max-page-size=16384 -Wl,--exclude-libs,ALL -Wl,-s -I"$obra/listo/include" "$aqui/x264.c" "$obra/listo/lib/libx264.a" -llog -lm -o "$sal/libx264app.so"
rm -rf "$obra"
ls -la "$sal"
