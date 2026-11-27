export const en = {
  visits: 'Visits', bookVisit: 'Book visit', bookedCount: '{count, plural, one {# booked visit} other {# booked visits}}',
  visitActions: 'Visit actions', closeDialog: 'Close dialog', peopleAndTasks: 'People & tasks',
  crewChecklist: 'Crew and checklist details', checklistProgress: '{done} of {total} checkpoints completed',
  checkpointsWaived: '{count, plural, one {# waived} other {# waived}}', showWork: 'View confirmed work',
  chooseResponsible: 'Choose responsible participant', changeResponsible: 'Change responsible participant',
  hideResponsible: 'Hide participant editor', noResponsible: 'No responsible participant assigned',
  vehicleReservationDetails: 'Vehicle reservation details',
  unstaffedConfirmation: 'Assign a crew before confirming the visit.',
  cancelResources: 'Cancelling releases the crew and the active vehicle reservation.',
  cancelReturnRequest: 'The linked return request will be available to book again.',
  closureBlockers: '{count, plural, one {# blocker} other {# blockers}}',
};

type Messages = typeof en;

export const it: Messages = {
  visits: 'Visite', bookVisit: 'Prenota visita', bookedCount: '{count, plural, one {# visita prenotata} other {# visite prenotate}}',
  visitActions: 'Azioni della visita', closeDialog: 'Chiudi finestra', peopleAndTasks: 'Squadre e attività',
  crewChecklist: 'Dettagli di squadre e checklist', checklistProgress: '{done} di {total} verifiche completate',
  checkpointsWaived: '{count, plural, one {# esentata} other {# esentate}}', showWork: 'Vedi lavori confermati',
  chooseResponsible: 'Scegli il partecipante responsabile', changeResponsible: 'Cambia il partecipante responsabile',
  hideResponsible: 'Chiudi la scelta del responsabile', noResponsible: 'Nessun partecipante responsabile assegnato',
  vehicleReservationDetails: 'Dettagli della prenotazione del veicolo',
  unstaffedConfirmation: 'Assegna una squadra prima di confermare la visita.',
  cancelResources: 'L’annullamento libera la squadra e la prenotazione attiva del veicolo.',
  cancelReturnRequest: 'La richiesta di ritorno collegata potrà essere prenotata di nuovo.',
  closureBlockers: '{count, plural, one {# impedimento} other {# impedimenti}}',
};

export const ru: Messages = {
  visits: 'Визиты', bookVisit: 'Забронировать визит', bookedCount: 'Забронировано: {count}',
  visitActions: 'Действия с визитом', closeDialog: 'Закрыть окно', peopleAndTasks: 'Бригады и задачи',
  crewChecklist: 'Состав бригад и чек-лист', checklistProgress: 'Выполнено {done} из {total} пунктов',
  checkpointsWaived: 'Снято {count}', showWork: 'Подтверждённые работы',
  chooseResponsible: 'Выбрать ответственного', changeResponsible: 'Сменить ответственного',
  hideResponsible: 'Свернуть выбор ответственного', noResponsible: 'Ответственный не назначен',
  vehicleReservationDetails: 'Детали бронирования машины',
  unstaffedConfirmation: 'Назначьте бригаду перед подтверждением визита.',
  cancelResources: 'Отмена освобождает бригаду и активный резерв машины.',
  cancelReturnRequest: 'Связанный запрос на повторный выезд можно будет забронировать снова.',
  closureBlockers: '{count, plural, one {# препятствие} few {# препятствия} many {# препятствий} other {# препятствия}}',
};

export const uz: Messages = {
  visits: 'Tashriflar', bookVisit: 'Tashrifni band qilish', bookedCount: '{count} ta band qilingan tashrif',
  visitActions: 'Tashrif amallari', closeDialog: 'Oynani yopish', peopleAndTasks: 'Brigadalar va vazifalar',
  crewChecklist: 'Brigada va tekshiruv ro‘yxati tafsilotlari', checklistProgress: '{total} banddan {done} tasi bajarildi',
  checkpointsWaived: '{count} banddan voz kechildi', showWork: 'Tasdiqlangan ishlarni ko‘rish',
  chooseResponsible: 'Mas’ul xodimni tanlash', changeResponsible: 'Mas’ul xodimni almashtirish',
  hideResponsible: 'Mas’ul xodim tanlovini yopish', noResponsible: 'Mas’ul xodim tayinlanmagan',
  vehicleReservationDetails: 'Transport bandlovi tafsilotlari',
  unstaffedConfirmation: 'Tashrifni tasdiqlashdan oldin brigada tayinlang.',
  cancelResources: 'Bekor qilish brigada va faol transport bandlovini bo‘shatadi.',
  cancelReturnRequest: 'Bog‘langan qayta tashrif so‘rovini yana band qilish mumkin bo‘ladi.',
  closureBlockers: '{count} to‘siq',
};
