# Does Gate.io send a candle for a minute without a trade, and at what price (node/gaps2.mjs), for CO's question on the uptrend ledger. Public reads only
import os,subprocess
subprocess.run(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../node/gaps2.mjs')],check=True)
