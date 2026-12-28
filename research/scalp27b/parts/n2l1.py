# n2l.py with one look at the order books instead of six over an hour: its log can only be read when the job is over
import os,sys
os.environ['TIMES']='1';HERE=os.path.dirname(os.path.abspath(__file__));__file__=HERE+'/n2l.py';exec(open(__file__).read())
