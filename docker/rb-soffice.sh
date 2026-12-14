#!/bin/sh
# rb-soffice: image-level LibreOffice defaults (see ../Dockerfile). Sets the en-US locale (Letter paper) and, for
# spreadsheet inputs, replaces the plain "--convert-to pdf" by the calc PDF filter with tagging off.
LANG=en_US.UTF-8
export LANG
unset LC_ALL LC_PAPER
last=
for a in "$@"; do last=$a; done
case "$last" in
  *.xlsx|*.xls|*.ods|*.csv)
    flt='pdf:calc_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"false"}}'
    n=$#; prev=
    while [ "$n" -gt 0 ]; do
      a=$1; shift
      if [ "$prev" = "--convert-to" ] && [ "$a" = "pdf" ]; then set -- "$@" "$flt"; else set -- "$@" "$a"; fi
      prev=$a; n=$((n - 1))
    done
    ;;
esac
exec /usr/bin/soffice "$@"
