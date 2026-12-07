import StudioShell from './editor/StudioShell';

/**
 * Studio Video + Link -> MP3. Wszystko kliencko w przegladarce, bez serwera
 * przechowujacego pliki (poza lekkim proxy audio do ominiecia CORS).
 */
export default function App() {
  return <StudioShell />;
}