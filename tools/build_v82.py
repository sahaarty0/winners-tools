import json,copy,sys,math
sys.path.insert(0,'tools')
from bench_lib import *
d=json.load(open('tools/src/benchmark_v8_1.json'))
o=copy.deepcopy(d)
R=lambda x:int(round(x))
changes=[]
def setv(obj,k,v,path):
    if obj[k]!=v: changes.append((path,obj[k],v))
    obj[k]=v
# 1 roles: every net = table(gross)
for r in o['roles']:
    for seg in('sme_local','large_multi'):
        s=r[seg]
        if not s.get('present'):continue
        blocks=[(s['gross'],s['net'])] if seg=='sme_local' else [(s['base_2024']['gross'],s['base_2024']['net']),(s['band_2026']['gross'],s['band_2026']['net'])]
        for g,n in blocks:
            for k in('floor','central','ceiling'): setv(n,k,R(net(g[k])),f"{r['id']}/{seg}/{k}")
roles={r['id']:r for r in o['roles']}
def rb(rid,seg):
    s=roles[rid][seg]; n=s['net'] if seg=='sme_local' else s['band_2026']['net']
    return {k:n[k] for k in('floor','central','ceiling')}
A={x:{seg:rb(x,seg) for seg in('sme_local','large_multi')} for x in('hr_specialist','hr_manager','hr_director')}
lv,fac=derive_levels(A['hr_specialist'],A['hr_manager'],A['hr_director'])
# ordering inside each segment
for seg in('sme_local','large_multi'):
    prev=None
    for c in ['L1','L2','L3','L4','L5','L6','L7']:
        b=lv[c][seg]
        assert b['floor']<=b['central']<=b['ceiling'],(c,seg,b)
        if prev: assert b['central']>prev['central'],(c,seg)
        prev=b
for L in o['levels']:
    for seg in('sme_local','large_multi'):
        for k in('floor','central','ceiling'): setv(L['net'][seg],k,lv[L['code']][seg][k],f"level {L['code']}/{seg}/{k}")
    f=fac
    if L['code']=='L1': L['derivation'].update({'factor':round(f['sme_local']['L2_to_L5_step'],4),'factor_large_multi':round(f['large_multi']['L2_to_L5_step'],4)})
    if L['code'] in('L3',): L['derivation'].update({'factor':round(f['sme_local']['L2_to_L5_step'],4),'factor_large_multi':round(f['large_multi']['L2_to_L5_step'],4)})
    if L['code']=='L4': L['derivation'].update({'factor':round(f['sme_local']['L2_to_L5_step']**2,4),'factor_large_multi':round(f['large_multi']['L2_to_L5_step']**2,4)})
    if L['code']=='L6': L['derivation'].update({'factor':round(f['sme_local']['L5_to_L7_step'],4),'factor_large_multi':round(f['large_multi']['L5_to_L7_step'],4)})
lvmap={L['code']:L for L in o['levels']}
# 2 titles
obs={}
for t in o['titles']:
    ref=t['references']; lb=ref['level_band']; L=lvmap[t['level']]['net']['sme_local']
    lb['net']={'low':R(L['floor']*lb['visibility_discount']),'mid':R(L['central']*lb['visibility_discount']),'high':R(L['ceiling']*lb['visibility_discount'])}
    m=ref['market_observed']
    if m['present']:
        lows=[];highs=[]
        for p in m['postings_detail']:
            if p['basis']=='monthly_gross': p['net_low']=R(net(p['low']));p['net_high']=R(net(p['high']))
            lows.append(p['net_low']);highs.append(p['net_high'])
            obs.setdefault(t['level'],{})[(p['low'],p['high'],p['basis'],p['source'],p['date'])]=(p['net_low'],p['net_high'])
        m['net_low']=min(lows);m['net_high']=max(highs)
    s=ref['survey']
    if s['present']:
        r=roles[s['role_id']]['large_multi']
        s['net']=dict(r['band_2026']['net']);s['gross']=dict(r['band_2026']['gross'])
# 3 market check
for c,mc in o['market_check'].items():
    if c in obs:
        v=obs[c].values();lo=min(a for a,b in v);hi=max(b for a,b in v)
        mc['observed_net_low']=lo;mc['observed_net_high']=hi
        L=lvmap[c]['net']['sme_local'];mid=(lo+hi)/2
        mc['derived_vs_observed']='derived band sits INSIDE observed postings' if L['floor']<=mid<=L['ceiling'] else ('derived band sits BELOW observed postings' if mid>L['ceiling'] else 'derived band sits ABOVE observed postings')
# 4 conversion table
ct=o['conversion_table']
src=[s for s in ct['sources'] if 'ab-accountants' not in s]
src.insert(0,'https://eta.gov.eg/sites/default/files/2024-03/law_no.7-2024.pdf')
ct['sources']=src
ct['law']='Income Tax Law 91/2005 as amended by Law 7 of 2024 (Articles 8 and 13), effective 1 March 2024'
cols=[]
prev=0
for i,(lim,b) in enumerate(COLS):
    cols.append({'id':'c%d'%(i+1),'taxable_over':prev,'taxable_up_to':lim,'bands':[{'from':lo,'to':hi,'rate':r} for lo,hi,r in b]})
    prev=lim
ct['income_tax']={'rule':'Article 8 is a six-column table. The column is chosen by total annual taxable income; each higher column drops the lowest band, so that band is re-taxed at the next rate from the first pound.','column_selected_on':'annual taxable income after the personal exemption','rounding':'annual taxable income is rounded down to the nearest 10 before the table is applied','personal_exemption_annual':20000,'effective_from':'2024-03-01','thresholds':[600000,700000,800000,900000,1200000],'columns':cols}
ct['brackets']=[{'from':b['from'],'to':b['to'],'rate':b['rate']} for b in cols[0]['bands']]
ct['brackets_note']='First column only (annual taxable income up to 600,000). Higher columns are in income_tax.columns. The earlier seven-row flat ladder is removed because it cannot express the rule.'
ct.pop('phase_out_above_600000',None)
ct['formula']='insurance = employee rate x min(gross, cap); taxable_annual = (gross - insurance) x 12 - 20,000, rounded down to the nearest 10; tax = bands of the Article 8 column that taxable_annual falls in; net = gross - insurance - tax / 12'
ct['computed_on']={'insurance_year':2027,'employee_insurance_rate':EMP,'insurable_wage_cap_monthly':CAP,'comparison_year':2026,'comparison_cap_monthly':16700,'comparison_employee_rate':0.11,'note':'Every net figure in this file is computed on the 2027 employee insurance: 11.5 percent (old-age share 9.5) on an insurable wage capped at 19,300 a month, both in force from 1 January 2027. The cap is a parameter. The 2026 cap of 16,700 is kept only as a dated comparison.'}
ct['worked_examples']=[{'gross':g,'net':R(net(g))} for g in (7000,8500,10000,20000,30000,50000,100000)]
ct['employee_insurance_rate']=EMP
ct['insurable_wage_cap_monthly']=CAP
si=ct['social_insurance']
si['insurable_wage_cap_monthly']=CAP
si['employee_rate']=EMP;si['employer_rate']=0.1925;si['total_rate']=0.3075
si['employer_breakdown']['old_age_disability_death']=0.125;si['employee_breakdown']['old_age_disability_death']=0.095
si['rates_basis']='Rates from 1 January 2027: the old-age, disability and death share rises by half a point for each side (employee 9.5, employer 12.5), as Article 19 of the Social Insurance and Pensions Law (No. 148) schedules (one point every seven years, split equally, first step on 1 January 2027). The law itself sets the rate step, so no separate circular is needed for it. The other shares are unchanged. In 2026 the totals were employee 11 and employer 18.75.'
si['sources']=si['sources']+['https://www.sog.eg/blog/payroll-system-insurable-wage-2027-egypt-social-insurance-test-cases','https://mercer.com/insights/law-and-policy/egypt-consolidates-pension-and-employee-social-insurance-law']
si['cap_schedule']=[
 {'year':2027,'insurable_wage_cap_monthly':19300,'insurable_wage_floor_monthly':3200,'effective_from':'2027-01-01','status':'rates set by Article 19 of the Social Insurance and Pensions Law (No. 148); cap and floor as announced for 2027','basis':'Rates from Article 19, which adds one point every seven years from the law start date, split equally. After the first seven years the law moves the cap and floor by inflation, and the 2027 values (19,300 and 3,200) are those reported from the NOSI announcement','sources':['https://www.sog.eg/blog/payroll-system-insurable-wage-2027-egypt-social-insurance-test-cases','https://www.elwatannews.com/news/details/8397469'],'source_note':'Article 19 is quoted in legal press. The cap and floor come from legal and payroll publications that cite the NOSI announcement. The announcement text and its number were not read directly.'},
 {'year':2026,'insurable_wage_cap_monthly':16700,'effective_from':'2026-01-01','status':'in force until 31 December 2026, comparison only','sources':['https://www.bdo.global/en-gb/insights/tax/expatriate-tax/egypt-maximum-and-minimum-salaries-subject-to-social-insurance-increased','https://enterpriseam.com/egypt/2025/12/01/national-organization-for-social-ins-raises-minimum-insurable-wage-to-egp-2-7k/']}]
si['computed_on_cap_year']=2027
si['cap_note']='Figures in this file use the 2027 cap of 19,300 a month and the 2027 employee rate of 11.5 percent. For comparison, 2026 was a cap of 16,700 and a rate of 11 percent.'
FL=FLOOR_NET
sf=o['statutory_floor']['planning_floor']; sf['net_monthly']=FL
o['rules']['wage_floor']=o['rules']['wage_floor'].replace('7,240',f'{FL:,}')
o['statutory_floor']['treatment']=o['statutory_floor']['treatment'].replace('7,240',f'{FL:,}')
for L in o['levels']:
    for k in('basis',):
        if k in L and L[k]: L[k]=L[k].replace('7240',str(FL)).replace('7,240',f'{FL:,}')
    if L.get('derivation') and L['derivation'].get('rule'): L['derivation']['rule']=L['derivation']['rule'].replace('7,240',f'{FL:,}')
o['level_rules']['wage_floor']=o['level_rules']['wage_floor'].replace('7,240',f'{FL:,}')
o['review_log']['pass1_floor_and_ordering']=[x.replace('7,240',f'{FL:,}') for x in o['review_log']['pass1_floor_and_ordering']]
# 5 metadata
o['version']='1.1.2';o['release']='v8.2';o['supersedes']='1.1.1';o['generated']='2026-12-21'
o['additive_only']=False
o['additive_note']='v8.2 changes values. Every net figure now comes from one conversion table (Article 8, six columns, round-down-to-10) applied to gross; the 7 roles, 7 levels and 99 titles share that base. Gross figures, factors on gross, ad bands and survey rows are unchanged.'
o['review_log']['pass5_one_base_v8_2']=['Tax table: Article 8 as replaced by Law 7 of 2024, six columns chosen by annual taxable income after the 20,000 exemption, annual base rounded down to 10. Reproduces the Law 7 table on the 2026 cap (49,331 for 65,000 gross, 49,330.71) before the cap update.',
 'Roles: all 54 net cells equal the conversion of the gross beside them, on the 2027 insurance (11.5 percent, cap 19,300). The embedded copy in the live tool is updated to the same figures.',
 'Levels: anchors L2, L5, L7 copied from roles; L1, L3, L4, L6 derived from the anchor central with per-segment step factors, as in v8.1; floor of the planning-floor net (8,500 gross, 7,206 net on 2027 insurance) on L1.',
 'Titles: level band nets follow the levels; gross-basis postings are re-converted; survey blocks carry the role band.',
 'Method change to note: v8.1 large and multinational 2026 net was the 2024 net times 1.3689. In v8.2 it is the 2026 gross (2024 gross times 1.3689) converted by the table. The survey publishes gross only.']
json.dump(o,open('benchmark_v8_2.json','w'),ensure_ascii=False,indent=1)
print('changes',len(changes))
import collections
print(collections.Counter(c[0].split('/')[0] if not c[0].startswith('level') else 'levels' for c in changes))
print({k:(v['derived_vs_observed'],v['observed_net_low'],v['observed_net_high']) for k,v in o['market_check'].items()})
print({k:(d['market_check'][k]['derived_vs_observed']) for k in d['market_check']})
for l in o['levels']: print(l['code'],l['net'])
print(fac)
