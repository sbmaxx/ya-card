# WebGL-визитка [rozhdestvenskiy.ru](https://rozhdestvenskiy.ru/)

Ветка `webgl` содержит исходники главной страницы. Обе стороны визитки
доступны по отдельным адресам [RU](https://rozhdestvenskiy.ru/) и
[EN](https://rozhdestvenskiy.ru/en/).

## Сборка главной

```sh
cd webgl
nvm use
npm ci
npm run build
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist/home
```

Откройте [локальную страницу](http://127.0.0.1:8080/). Если Node.js уже
установлен без nvm, пропустите `nvm use`. Для точного воспроизведения
сжатых файлов использовался Node.js 22.13.1.

Точка входа сборки — [webgl/variants/build.mjs](webgl/variants/build.mjs).
В `webgl/dist/home/` попадают только два HTML-файла, скрипты
сцены и облегчённой графики, а также сжатые копии. Существующие на сервере
`/plain/` и картинки для предпросмотра ссылок остаются отдельными ресурсами.
[Проверка сборки и публикация](webgl/DEPLOYMENT.md).

## Историческая React-версия в корне

<p align="center">
  <img src="./ya-card-horizontal.jpg"/>
</p>
<p align="center">
  <img src="./ya-card-vertical.jpg"/>
</p>

Визитная карточка <s>по БЭМ</s> как продолжение проекта [bem-vcard-enb](https://github.com/bem-vcard-enb)
* react
* webpack
* магия
* заинлайненные SVG-логотипы для поддержки Retina;
* заинлайненная статика (JS, CSS);
* plain javascript на клиенте;
* нет внешних запросов;
* корректная поддержка различных разрешений на мобильных устройствах;
* поддержка тёмной темы;
* поддержка [Person microdata](http://www.data-vocabulary.org/Person).

## Development
```bash
git clone https://github.com/sbmaxx/ya-card.git
cd ya-card
npm install
npm start
```
Свои данные изменять в `data.js` в корне проекта.

## Production
```bash
npm run build && npm run cleanup
```

После этого положить `dist/index.html` на любой сервер.
