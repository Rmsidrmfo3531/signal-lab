set -e
cd research/scalp27
nproc; free -g | sed -n 2p; df -h / | tail -1
python3 probe.py
