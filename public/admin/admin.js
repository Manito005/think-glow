'use strict';

(() => {
  const $ = id => document.getElementById(id);
  let currentStaff = null;

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(result.message || `Erro HTTP ${response.status}`);
    }

    return result;
  }

  function showDenied(message) {
    $('loading').hidden = true;
    $('dashboard').hidden = true;
    $('denied').hidden = false;
    $('deniedMessage').textContent = message;
  }

  function renderStaff(staff) {
    const container = $('staffList');
    container.replaceChildren();

    if (!staff.length) {
      container.textContent = 'Ainda não existem contas de equipa.';
      return;
    }

    staff.forEach(person => {
      const card = document.createElement('article');
      card.className = 'staff-card';

      const name = document.createElement('h3');
      name.textContent = person.full_name;

      const details = document.createElement('p');
      details.textContent =
        `${person.role === 'owner' ? 'Owner' : 'Funcionário'} · ` +
        `${person.active ? 'Ativo' : 'Inativo'}`;

      const permissions = document.createElement('p');
      permissions.textContent = 'Permissões: ' +
        (person.permissions.includes('*')
          ? 'Todas'
          : person.permissions.join(', '));

      card.append(name, details, permissions);

      const actions = document.createElement('div');
      actions.className = 'staff-actions';

      const toggle = document.createElement('button');
      toggle.className = 'secondary';
      toggle.textContent = person.active ? 'Desativar' : 'Ativar';
      toggle.disabled = person.id === currentStaff.id;

      toggle.addEventListener('click', async () => {
        if (!confirm(`Queres ${person.active ? 'desativar' : 'ativar'} esta conta?`)) return;

        toggle.disabled = true;
        try {
          await api(`/api/admin/staff/${encodeURIComponent(person.id)}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ active: !person.active })
          });
          await loadStaff();
        } catch (error) {
          alert(error.message);
          toggle.disabled = false;
        }
      });

      actions.append(toggle);
      card.append(actions);
      container.append(card);
    });
  }

  async function loadStaff() {
    $('staffMessage').textContent = 'A carregar equipa...';

    try {
      const result = await api('/api/admin/staff');
      renderStaff(result.staff || []);
      $('staffMessage').textContent = '';
    } catch (error) {
      $('staffMessage').textContent = error.message;
    }
  }

  function updateRoleFields() {
    const isOwner = $('role').value === 'owner';

    $('permissionFields').hidden = isOwner;

    $('roleInfo').textContent = isOwner
      ? 'Se o email já pertencer a uma conta, essa mesma conta será promovida a Owner, mantendo o UUID, email e palavra-passe. Se ainda não existir conta, será enviado um convite.'
      : 'Será criado um perfil de funcionário. Se o email já pertencer a uma conta existente, essa mesma conta será utilizada.';

    $('createStaff').querySelector('button[type="submit"]').textContent =
      isOwner ? 'Promover conta para Owner' : 'Criar conta e enviar convite';
  }

  async function initialize() {
    try {
      const result = await api('/api/admin/me');
      currentStaff = result.staff;

      if (!currentStaff || currentStaff.active !== true) {
        return showDenied('Conta administrativa não ativa.');
      }

      $('loading').hidden = true;
      $('dashboard').hidden = false;
      $('logout').hidden = false;
      $('welcome').textContent = currentStaff.full_name;
      $('roleBadge').textContent =
        currentStaff.role === 'owner' ? 'OWNER' : 'FUNCIONÁRIO';

      if (currentStaff.role === 'owner') {
        $('ownerArea').hidden = false;
        await loadStaff();
      } else {
        $('employeeArea').hidden = false;
        $('employeePermissions').textContent =
          'Permissões: ' + (result.permissions || []).join(', ');
      }
    } catch (error) {
      showDenied(error.message);
    }
  }

  $('role').addEventListener('change', updateRoleFields);
  updateRoleFields();

  $('createStaff').addEventListener('submit', async event => {
    event.preventDefault();

    const button = event.submitter;
    const role = $('role').value;
    const permissions = role === 'owner'
      ? []
      : [...$('permissionFields').querySelectorAll('input:checked')]
          .map(input => input.value);

    button.disabled = true;
    $('formMessage').textContent = role === 'owner'
      ? 'A promover conta para Owner...'
      : 'A criar ou atualizar perfil de funcionário...';

    try {
      const result = await api('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          full_name: $('fullName').value.trim(),
          email: $('email').value.trim(),
          role,
          permissions
        })
      });

      $('formMessage').textContent = result.message;
      $('createStaff').reset();
      updateRoleFields();
      await loadStaff();
    } catch (error) {
      $('formMessage').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  $('refresh').addEventListener('click', loadStaff);

  $('logout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', {
        method: 'POST',
        body: JSON.stringify({})
      });
    } finally {
      location.href = '/';
    }
  });

  initialize();
})();
