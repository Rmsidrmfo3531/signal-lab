# the first tables of n2a.py by themselves, without the shaken scores and the other dice, which take an hour
import os
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'n2a.py')).read().split("def shaken(")[0])
