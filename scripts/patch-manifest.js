// Adds the permissions the app needs to the generated AndroidManifest.xml (safe to run twice).
const fs = require('fs');
const file = process.argv[2];
let x = fs.readFileSync(file, 'utf8');
if (!/usesCleartextTraffic/.test(x)) x = x.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
const add = [
  ['android.permission.INTERNET', '<uses-permission android:name="android.permission.INTERNET" />'],
  ['android.permission.CAMERA', '<uses-permission android:name="android.permission.CAMERA" />'],
  ['android.hardware.camera', '<uses-feature android:name="android.hardware.camera" android:required="false" />']
];
add.forEach(([key, line]) => { if (x.indexOf(key) < 0) x = x.replace('</manifest>', '    ' + line + '\n</manifest>'); });
fs.writeFileSync(file, x);
console.log('Manifest patched:', file);
