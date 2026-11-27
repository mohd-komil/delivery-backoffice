import type { Locale } from './config';

const en = {
  close: 'Close document', loading: 'Loading document…', unavailable: 'The document could not be loaded. Check your connection and access, then try again.',
  retry: 'Try again', download: 'Download', unsupported: 'This file type cannot be displayed in the application.',
  odoo: 'Odoo assembly instructions', configuration: 'Configuration {id}',
};
type Messages = Record<keyof typeof en, string>;
const it: Messages = {
  close: 'Chiudi documento', loading: 'Caricamento documento…', unavailable: 'Impossibile caricare il documento. Verifica connessione e accesso, poi riprova.',
  retry: 'Riprova', download: 'Scarica', unsupported: 'Questo tipo di file non può essere visualizzato nell’applicazione.',
  odoo: 'Istruzioni di montaggio da Odoo', configuration: 'Configurazione {id}',
};
const ru: Messages = {
  close: 'Закрыть документ', loading: 'Загрузка документа…', unavailable: 'Не удалось загрузить документ. Проверьте соединение и доступ, затем повторите попытку.',
  retry: 'Повторить', download: 'Скачать', unsupported: 'Этот тип файла нельзя открыть в приложении.',
  odoo: 'Инструкция по сборке из Odoo', configuration: 'Конфигурация {id}',
};
const uz: Messages = {
  close: 'Hujjatni yopish', loading: 'Hujjat yuklanmoqda…', unavailable: 'Hujjatni yuklab bo‘lmadi. Ulanish va ruxsatni tekshirib, qayta urinib ko‘ring.',
  retry: 'Qayta urinish', download: 'Yuklab olish', unsupported: 'Bu turdagi faylni ilovada ko‘rib bo‘lmaydi.',
  odoo: 'Odoo yig‘ish yo‘riqnomasi', configuration: 'Konfiguratsiya {id}',
};
export const documentMessages: Record<Locale, Messages> = { en, it, ru, uz };
