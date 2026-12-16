/**
 * The contact list editor dialog (SOGo's list editor, UIxContactEditorTemplate.wox "list editor"): display name,
 * nickname, description and members. Members are picked from the people in the address books or typed as an email address.
 */
import { $, debounce, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { errorMessage, openModal, toast } from '../../core/ui.js';
import { MIN_SEARCH_LENGTH } from './cards.js';
import { addMember, buildListPayload, memberFromSummary, memberFromText, removeMember, validateList } from './lists.js';
import { avatarMarkup } from './markup.js';
import { newCardId, saveCard, searchAllContacts } from './requests.js';

const SUGGEST_DELAY_MS = 250;
const MAX_SUGGESTIONS = 8;

function membersMarkup(members) {
  if (members.length === 0) return html`<p class="inline-note">No members yet. Search for a person or type an email address below.</p>`;
  return html`<ul class="member-list">${members.map(
    (member, index) => html`<li class="member-item">${avatarMarkup({ name: member.name || member.email })}<span class="member-text"><b>${member.name || member.email}</b>${member.email && member.email !== member.name ? html`<small>${member.email}</small>` : ''}</span><button type="button" class="icon-button" data-remove-member="${index}" aria-label="Remove ${member.name || member.email}"><span data-icon="x"></span></button></li>`,
  )}</ul>`;
}

function suggestionsMarkup(suggestions) {
  return suggestions.map(
    (entry, index) => html`<li role="option"><button type="button" class="suggestion" data-suggest="${index}">${avatarMarkup({ name: entry.name })}<span class="member-text"><b>${entry.name}</b><small>${entry.email}${entry.containerName ? ` · ${entry.containerName}` : ''}</small></span></button></li>`,
  );
}

/**
 * Opens the editor.
 * @param {{book: object, list: object, isNew: boolean, onSaved: (result: {pid: string, id: string}) => void}} options
 *   `list` is a parsed list (parseList) or a new one (emptyList); it is copied, not modified.
 */
export function openListEditor({ book, list, isNew, onSaved }) {
  const form = structuredClone(list);
  let suggestions = [];
  let searchVersion = 0;
  const body = document.createElement('div');
  body.className = 'list-editor';

  const members = () => $('[data-members]', body);
  const drawMembers = () => {
    render(members(), membersMarkup(form.members));
    iconize(members());
  };
  const drawSuggestions = (note = '') => {
    const host = $('[data-suggestions]', body);
    render(host, suggestionsMarkup(suggestions));
    iconize(host);
    host.hidden = suggestions.length === 0;
    $('[data-suggest-status]', body).textContent = note;
    $('#memberSearch', body).setAttribute('aria-expanded', String(suggestions.length > 0));
  };

  render(
    body,
    html`<div><label class="field-label" for="listName">Display name</label>
      <input id="listName" class="text-field" type="text" value="${form.name}" autocomplete="off" data-field="name" aria-describedby="listNameError"><span class="field-error" id="listNameError" hidden></span></div>
      <div><label class="field-label" for="listNickname">Nickname</label><input id="listNickname" class="text-field" type="text" value="${form.nickname}" autocomplete="off" data-field="nickname"></div>
      <div><label class="field-label" for="listDescription">Description</label><textarea id="listDescription" class="text-field" rows="3" data-field="description">${form.description}</textarea></div>
      <section class="editor-section"><div class="editor-heading">Members</div>
        <div data-members></div>
        <div class="member-add">
          <label class="field-label" for="memberSearch">Add a member</label>
          <input id="memberSearch" class="text-field" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="memberSuggestions" placeholder="Name or email address" autocomplete="off" spellcheck="false">
          <ul id="memberSuggestions" class="suggestion-list" role="listbox" data-suggestions hidden></ul>
          <span class="field-hint" data-suggest-status role="status"></span>
        </div>
      </section>`,
  );
  drawMembers();

  on(body, 'input', '[data-field]', (_event, element) => {
    form[element.dataset.field] = element.value;
  });
  on(body, 'click', '[data-remove-member]', (_event, button) => {
    form.members = removeMember(form.members, Number(button.dataset.removeMember));
    drawMembers();
  });
  const add = (member) => {
    form.members = addMember(form.members, member);
    suggestions = [];
    $('#memberSearch', body).value = '';
    drawMembers();
    drawSuggestions();
    $('#memberSearch', body).focus();
  };
  on(body, 'click', '[data-suggest]', (_event, button) => {
    const chosen = suggestions[Number(button.dataset.suggest)];
    if (chosen) add(memberFromSummary(chosen));
  });

  const search = debounce(async (text) => {
    searchVersion += 1;
    const version = searchVersion;
    if (text.length < MIN_SEARCH_LENGTH) {
      suggestions = [];
      drawSuggestions();
      return;
    }
    try {
      const found = await searchAllContacts(text, { excludeLists: true });
      if (version !== searchVersion) return;
      suggestions = found.filter((entry) => entry.email).slice(0, MAX_SUGGESTIONS);
      drawSuggestions(suggestions.length === 0 ? 'No matching people. Press Enter to add an email address you typed.' : '');
    } catch (error) {
      if (version !== searchVersion) return;
      suggestions = [];
      drawSuggestions(errorMessage(error));
    }
  }, SUGGEST_DELAY_MS);
  $('#memberSearch', body).addEventListener('input', (event) => {
    search(event.target.value.trim());
  });
  $('#memberSearch', body).addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    search.cancel();
    const typed = memberFromText(event.target.value);
    if (typed) add(typed);
    else if (suggestions[0]) add(memberFromSummary(suggestions[0]));
    else drawSuggestions('Enter a valid email address, or pick someone from the suggestions.');
  });

  async function save() {
    const checked = validateList(form);
    const error = $('#listNameError', body);
    error.hidden = !checked.errors.name;
    error.textContent = checked.errors.name ?? '';
    $('#listName', body).toggleAttribute('aria-invalid', Boolean(checked.errors.name));
    if (!checked.valid) {
      $('#listName', body).focus();
      return false;
    }
    if (isNew) {
      const reserved = await newCardId(book.id);
      form.id = reserved.id;
      form.pid = reserved.pid;
    }
    onSaved(await saveCard(form.pid, form.id, buildListPayload(form)));
    toast(isNew ? 'List created' : 'List saved');
    return undefined;
  }

  openModal({
    title: isNew ? 'New contact list' : 'Edit contact list',
    body,
    size: 'wide',
    actions: [{ label: 'Cancel' }, { label: isNew ? 'Create list' : 'Save', kind: 'primary', onClick: save }],
  });
}
