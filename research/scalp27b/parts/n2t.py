# What a one-minute candle of Gate.io with volume 0 is (node/zero.mjs), held against the venue's trades, for CO's question on the uptrend ledger. Public reads only
import os,subprocess
subprocess.run(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../node/zero.mjs')],check=True)
