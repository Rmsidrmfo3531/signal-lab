# The ledger's Gate.io reads right now on the real addresses (node/live2.mjs): are all coins read, and does a feed that goes on by four hours say the same as one that reads everything anew?
import os,subprocess
subprocess.run(['node',os.path.join(os.path.dirname(os.path.abspath(__file__)),'../node/live2.mjs')],check=True)
