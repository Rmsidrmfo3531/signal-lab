# The first round of the paper ledger, 2026-12-29 11:00 KST, read anew from Gate.io (node/round.mjs). Public reads only
import os,subprocess
subprocess.run(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../node/round.mjs'),'52514'],check=True)
