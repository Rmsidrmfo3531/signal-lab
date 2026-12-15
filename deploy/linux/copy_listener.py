#!/usr/bin/env python3
# The Telegram copy listener was retired with BingX (2026-12-16: "현재 서버에 있는 bingX와 관련된 모든 것들 지워줘 이제
# gateio만 쓰려고 해"). A server that still has the old signal-lab-copy service installed restarts into this file when it
# changes; it now does nothing and makes no network call, so the service sits idle until it is removed:
#   systemctl disable --now signal-lab-copy
import time

while True:
    time.sleep(86400)
