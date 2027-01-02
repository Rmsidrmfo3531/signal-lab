# Runs deep/bnmix.mjs, where the twelfth question is written down, and deep/bnsplit.mjs, with the corrected marks of sc12.py.
import os,runpy
os.environ['BNS']='bnsplit bnmix';runpy.run_path(os.path.join(os.path.dirname(os.path.abspath(__file__)),'sc12.py'),run_name='__main__')
