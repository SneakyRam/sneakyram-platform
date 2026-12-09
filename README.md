# deploy/www → sneakyram.in/hero/

Built static assets for the sneakyram.in hero (sky, clouds, moon, blossom tree, the boy).
Hostinger clones this branch into `public_html/hero/`; the root `public_html/index.html` loads
`/hero/app.<hash>.js` and `/hero/app.<hash>.css`. File names are content-hashed because the site's
`.htaccess` caches js/css/svg/woff2/jpg for a year as immutable.

Source lives in the private `SneakyRam/portfolio` repo (branch `sky-hero`). Do not edit files here by hand.
