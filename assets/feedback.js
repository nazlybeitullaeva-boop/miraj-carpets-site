 'use strict';
window.addEventListener('mirazh:open', ({ detail: { api, user, database } }) => {
  if (!database || !['owner', 'editor'].includes(user.role)) return;
  const section = document.getElementById('feedback-queue');
  const rows = document.getElementById('feedback-rows');
  const labels = {private:'Только для магазина',pending:'На проверке',published:'Опубликован',rejected:'Отклонён',withdrawn:'Согласие отозвано'};
  async function refresh() {
    try {
      const { feedback } = await api('/api/catalog', {action:'feedback-list'});
      rows.replaceChildren();
      if (!feedback.length) rows.textContent = 'Отзывов пока нет.';
      for (const review of feedback) {
        const card = document.createElement('article');
        const title = document.createElement('strong');
        title.textContent = review.display_name + ' · ' + labels[review.state];
        const text = document.createElement('p');
        text.textContent = review.original_text;
        card.append(title, text);
        if (user.role === 'owner' && review.state === 'pending' && review.consent) {
          const publish = document.createElement('button');
          publish.type = 'button';
          publish.textContent = 'Опубликовать';
          publish.onclick = async () => {
            publish.disabled = true;
            try {
              await api('/api/catalog', {action:'feedback-moderate',id:review.id,decision:'publish'});
              await refresh();
            } catch (error) {
              document.getElementById('status').textContent = error.message;
              publish.disabled = false;
            }
          };
          card.append(publish);
        }
        rows.append(card);
      }
    } catch (error) { rows.textContent = error.message; }
  }
  section.hidden = false;
  document.getElementById('feedback-refresh').onclick = refresh;
  refresh();
}, {once:true});
