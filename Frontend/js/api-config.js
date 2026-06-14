/* api-config.js – included in every HTML page
   Auto-switches between localhost (dev) and atmart.co.in (production) */
const API = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? 'http://localhost:3000'
  : 'https://atmart.co.in';
