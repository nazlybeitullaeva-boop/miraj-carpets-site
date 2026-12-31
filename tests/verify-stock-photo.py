import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location('stock',Path(__file__).resolve().parents[1]/'scripts'/'verify_live_stock.py')
stock=importlib.util.module_from_spec(spec)
spec.loader.exec_module(stock)

class SyncPhotos(unittest.TestCase):
    def test_exact_authorized_item_and_idempotence(self):
        photos=stock.original_photos({'preview':{'SRC':'/upload/a.jpg'},'gallery':[{'src':'/upload/b.jpg'},{'src':'/upload/a.jpg'},{'src':'https://other.invalid/upload/c.jpg'}]},'https://kovry-opt.ru')
        self.assertEqual(len(photos),2)
        c=[{'id':'p','supplier':'kovry-opt.ru','photos':[{'src':'/assets/photo-unavailable.svg'}]},{'id':'q','supplier':'kovry-opt.ru','photos':[]}]
        live={'kovry-opt.ru':{'v':{'productKey':'p','photos':photos}}}
        self.assertEqual(stock.recover_photos(c,live)['candidateOriginalsAdded'],2)
        self.assertEqual(stock.recover_photos(c,live)['candidateOriginalsAdded'],0)
        self.assertEqual(c[1]['photos'],[])
    def test_wrong_item_cannot_confirm_stock(self):
        c=[{'id':'p','supplier':'kovry-opt.ru','sizes':[{'supplierVariantId':'v','stockCheckedAt':'old','stockStatus':'В наличии','stockQty':5}]}]
        self.assertEqual(stock.apply_to_catalog(c,{'kovry-opt.ru':{'v':{'productKey':'q','qty':8}}},'new'),0)
        self.assertEqual(c[0]['sizes'][0]['stockStatus'],stock.STATUS_UNKNOWN)
        self.assertEqual(c[0]['sizes'][0]['stockCheckedAt'],'old')
        self.assertNotIn('stockQty',c[0]['sizes'][0])

if __name__=='__main__':
    unittest.main()
