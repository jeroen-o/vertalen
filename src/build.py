"""Bouwt index.html (één bestand) uit src/ + pdf.js + pdf-lib.
Gebruik: npm install && python3 src/build.py"""
import os
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = lambda f: os.path.join(root, 'src', f)
nm = os.path.join(root, 'node_modules')
t = open(src('template.html'), encoding='utf-8').read()
parts = [('/*PDFJS_WORKER*/', os.path.join(nm, 'pdfjs-dist/build/pdf.worker.min.js')),
         ('/*PDFJS*/', os.path.join(nm, 'pdfjs-dist/build/pdf.min.js')),
         ('/*PDFLIB*/', os.path.join(nm, 'pdf-lib/dist/pdf-lib.min.js')),
         ('/*CORE*/', src('core.js')), ('/*TM*/', src('tm.js')), ('/*APP*/', src('app.js'))]
for k, f in parts:
    code = open(f, encoding='utf-8').read().replace('</script', '<\\/script').replace('//# sourceMappingURL=', '// ')
    assert k in t, k
    t = t.replace(k, code, 1)
open(os.path.join(root, 'index.html'), 'w', encoding='utf-8').write(t)
print('index.html', len(t), 'bytes')
