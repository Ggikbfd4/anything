تحديث واجهة ClipAnything فقط
=============================

الملفات الموجودة في التحديث:
- src/first-step.css
- src/final-studio.css

طريقة التطبيق على Windows:
1) فك ضغط ملف التحديث.
2) افتح PowerShell داخل مجلد مشروع AWS الذي يحتوي على package.json.
3) خذ نسخة احتياطية:
   Copy-Item .\src\first-step.css .\src\first-step.css.backup -Force
   Copy-Item .\src\final-studio.css .\src\final-studio.css.backup -Force
4) انسخ الملفين من مجلد src داخل التحديث إلى مجلد src في مشروع AWS واستبدلهما.
5) شغّل:
   npm run build

هذا التحديث يغيّر ملفات CSS فقط. لا يحتوي على أي ملفات React/TypeScript أو Backend
أو API أو تسجيل دخول/خروج أو منطق تحميل YouTube أو معالجة الفيديو أو إعدادات المشروع.

مهم:
ملف FirstStep.tsx في النسخة القديمة مختلف عن الموجود في نسخة AWS. استبداله قد يمسح
وظائف موجودة في نسخة AWS؛ لذلك لم أضعه ضمن التحديث. التغيير هنا بصري عبر CSS فقط.
