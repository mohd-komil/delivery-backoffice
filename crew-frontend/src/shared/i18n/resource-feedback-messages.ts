import type { Locale } from './config';

const en = {
  unavailableTitle: 'Cannot connect to Crew',
  unavailableDescription: 'Check your internet connection. The server may be temporarily unavailable or restarting. Try again in a moment.',
  refreshTitle: 'Could not refresh',
  refreshDescription: 'The last loaded information is still shown. Check your connection and refresh again to see the latest changes.',
  busyTitle: 'Crew is busy',
  errorTitle: 'Could not load this page',
};
type ResourceFeedbackMessages = { [Key in keyof typeof en]: string };

const it: ResourceFeedbackMessages = {
  unavailableTitle: 'Impossibile connettersi a Crew',
  unavailableDescription: 'Verifica la connessione a Internet. Il server potrebbe essere temporaneamente non disponibile o in riavvio. Riprova tra poco.',
  refreshTitle: 'Aggiornamento non riuscito',
  refreshDescription: 'Sono ancora visibili le ultime informazioni caricate. Verifica la connessione e aggiorna per vedere le modifiche più recenti.',
  busyTitle: 'Crew è occupato',
  errorTitle: 'Impossibile caricare la pagina',
};
const ru: ResourceFeedbackMessages = {
  unavailableTitle: 'Нет соединения с Crew',
  unavailableDescription: 'Проверьте интернет. Сервер может быть временно недоступен или перезапускаться. Повторите попытку через некоторое время.',
  refreshTitle: 'Не удалось обновить',
  refreshDescription: 'Показываем последние загруженные данные. Проверьте соединение и обновите страницу, чтобы увидеть актуальные изменения.',
  busyTitle: 'Crew сейчас занят',
  errorTitle: 'Не удалось загрузить страницу',
};
const uz: ResourceFeedbackMessages = {
  unavailableTitle: 'Crew bilan ulanish yo‘q',
  unavailableDescription: 'Internet ulanishingizni tekshiring. Server vaqtincha ishlamayotgan yoki qayta ishga tushayotgan bo‘lishi mumkin. Birozdan keyin qayta urinib ko‘ring.',
  refreshTitle: 'Yangilab bo‘lmadi',
  refreshDescription: 'Oxirgi yuklangan ma’lumotlar ko‘rsatilmoqda. Eng so‘nggi o‘zgarishlarni ko‘rish uchun ulanishni tekshiring va qayta yangilang.',
  busyTitle: 'Crew hozir band',
  errorTitle: 'Sahifani yuklab bo‘lmadi',
};

export const resourceFeedbackMessages: Record<Locale, ResourceFeedbackMessages> = { en, it, ru, uz };
