"""Import the supplied Avito print export without inventing truncated text or star values.
Run with a Python environment containing pdfplumber, pypdf and Pillow.
"""
import sys, re, json, hashlib, datetime
from pathlib import Path
import pdfplumber
from pypdf import PdfReader

source=Path(sys.argv[1]); root=Path(__file__).resolve().parents[1]
pdf=pdfplumber.open(source); reader=PdfReader(source)
records=[]; current=None; unrated=False; positions=[]
months='января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split()
def date_value(label):
    if label=='вчера': return '2026-12-02'
    match=re.match(r'(\d+) (\w+)(?: (\d{4}))?',label)
    if not match or match[2] not in months:return None
    return datetime.date(int(match[3] or 2026),months.index(match[2])+1,int(match[1])).isoformat()
for page_index,page in enumerate(pdf.pages):
    filtered=page.filter(lambda o:o.get('object_type')!='char' or (o['x0']>=208 and 30<o['top']<806 and not (780<o['top']<783 and o['size']>9)))
    lines=filtered.extract_text_lines()
    for i,line in enumerate(lines):
        text=line['text'].strip(); x=line['x0']; y=line['top']
        if text=='Отзывы без оценки':unrated=True;continue
        is_name=abs(x-234.8)<1 and i+1<len(lines) and (lines[i+1]['text']=='вчера' or re.match(r'^\d{1,2} (?:'+ '|'.join(months)+')',lines[i+1]['text']))
        if is_name:
            label=lines[i+1]['text'].split(' · ')[0]
            current=dict(id=f'avito-pdf-{len(records)+1:03d}',author=text,dateLabel=label,date=date_value(label),text='',rating=None,ratingUnavailable=not unrated,source='avito',sourceUrl='',sourceDocument=source.name,sourcePage=page_index+1,sourceTitle='',incomplete=False,productId='',reply='',photos=[],consent=True,photoConsent=True,consentEvidence='Перенос предоставленных владельцем отзывов; разрешение на фото подтверждено в чате 03.12.2026')
            records.append(current);positions.append((page_index,y,current));continue
        if not current:continue
        if abs(x-234.8)<1:continue # date line
        if text.startswith(('Сделка состоялась','Сделка сорвалась','Не договорились')) and x>250:
            current['sourceTitle']=text.split(' · ',1)[-1] if ' · ' in text else '';continue
        if text.startswith('Показать целиком'):current['incomplete']=True;continue
        if text.startswith(('Вы обжаловали','Заказано с Авито','Ковры от дилера','5.0 131','Кошелёк','Помощь','Авито —','вы принимаете')):continue
        if abs(x-208.9)>1:continue
        current['text']+=(' ' if current['text'] else '')+text
    # Image XObjects contain real photos even when the PDF renderer shows white thumbnails.
    for picture in page.images:
        if not (200<picture['x0']<380 and 25<picture['width']<100 and 25<picture['height']<100):continue
        candidates=[(pi,y,r) for pi,y,r in positions if pi<page_index or (pi==page_index and y<picture['top'])]
        if not candidates:continue
        r=candidates[-1][2]
        im=reader.pages[page_index].images['/'+picture['name']].image.convert('RGB')
        # Avatars are 96x96; never repurpose them as carpet photos.
        if im.width==96 and im.height==96:continue
        im.thumbnail((1200,1200))
        folder=root/'assets/reviews';folder.mkdir(exist_ok=True)
        filename=f"{r['id']}-{len(r['photos'])+1}.webp"
        im.save(folder/filename,'WEBP',quality=84)
        r['photos'].append(dict(src='/assets/reviews/'+filename,alt='Фото покупателя к отзыву '+r['author']))
seen=set();unique=[]
for r in records:
    r['incomplete']=r['incomplete'] or r['text'].endswith(('...','…'))
    assert r['text'],r
    key=(r['author'],r['date'],re.sub(r'\s+',' ',r['text']))
    if key not in seen:unique.append(r);seen.add(key)
(root/'data/reviews.json').write_text(json.dumps(unique,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
report=dict(source=source.name,sha256=hashlib.sha256(source.read_bytes()).hexdigest(),pages=len(pdf.pages),extracted=len(records),imported=len(unique),duplicates=len(records)-len(unique),incomplete=sum(r['incomplete'] for r in unique),photos=sum(len(r['photos']) for r in unique),individualRatingsUnavailable=sum(r['ratingUnavailable'] for r in unique),unrated=sum(not r['ratingUnavailable'] for r in unique),sourceAggregate=dict(count=131,counts={'5':128,'4':2,'3':0,'2':0,'1':1},average=(128*5+2*4+1)/131),notes=['All individual stars have identical black vector fills in the print export; individual ratings cannot be recovered reliably.','Full text behind collapsed controls is not included in the PDF.','No public per-review links or verified catalog product identifiers in source.','Dates without year resolved against PDF print timestamp 2026-12-03.'])
(root/'data/review-import-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=2))
