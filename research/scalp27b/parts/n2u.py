# Does Gate.io take limit and to together (node/limit_to.mjs), for the correction of the uptrend ledger. Public reads only
import os,subprocess
subprocess.run(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../node/limit_to.mjs')],check=True)
