#!/bin/sh
# Launcher for chrome-headless-shell (CHROME_PATH / PUPPETEER_EXECUTABLE_PATH point here).
# --font-render-hinting=none: without it the headless shell hints glyph outlines differently from the full Chrome the old image
# had, which changes text widths (and so line breaks) in the PDFs. With it the output matches the full Chrome (verified by a pixel diff).
exec /opt/chrome-headless-shell/chrome-headless-shell --font-render-hinting=none "$@"
