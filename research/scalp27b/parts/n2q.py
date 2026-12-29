# How often a coin has no one-minute candle (node/gaps.mjs), for CO's question on the uptrend ledger. Public reads only
import os,subprocess
subprocess.run(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../node/gaps.mjs')],check=True)
