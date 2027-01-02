# Runs deep/live200.mjs, where the twentieth question is written down, with the corrected marks of sc12.py.
import os,runpy
os.environ['BNS']='live200';runpy.run_path(os.path.join(os.path.dirname(os.path.abspath(__file__)),'sc12.py'),run_name='__main__')
