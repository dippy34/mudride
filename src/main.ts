import { App } from './app';
import { debugView } from './debugView';

const params = new URLSearchParams(location.search);
if (params.has('debug')) {
  import('./ui/style.css');
  debugView(params);
} else {
  const app = new App();
  (window as unknown as { __app: App }).__app = app;
  app.start();
}
