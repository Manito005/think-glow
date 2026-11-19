'use strict';

import { createClient } from '@supabase/supabase-js';

const ACCESS_COOKIE = 'tg_access_token';
const REFRESH_COOKIE = 'tg_refresh_token';
const COOKIE_AGE = 7 * 24 * 60 * 60;

function json(data, status = 200, cookies = []) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });

  for (const cookie of cookies) {
    headers.append('Set-Cookie', cookie);
  }

  return new Response(JSON.stringify(data), { status, headers });
}

function readCookies(request) {
  const result = {};

  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;

    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();

    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }

  return result;
}

function makeCookie(name, value, maxAge = COOKIE_AGE) {
  return `${name}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function sessionCookies(session) {
  return [
    makeCookie(ACCESS_COOKIE, session.access_token),
    makeCookie(REFRESH_COOKIE, session.refresh_token)
  ];
}

function clearCookies() {
  return [
    makeCookie(ACCESS_COOKIE, '', 0),
    makeCookie(REFRESH_COOKIE, '', 0)
  ];
}

function getClient(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Configuração do Supabase incompleta.');
  }

  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false
    }
  });
}

function getAdminClient(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
    throw new Error('Configuração administrativa incompleta.');
  }

  return createClient(
    env.SUPABASE_URL,
    env.SUPABASE_SECRET_KEY,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false
      }
    }
  );
}

async function getStaffContext(request, env) {
  const cookies = readCookies(request);

  const access_token = cookies[ACCESS_COOKIE];
  const refresh_token = cookies[REFRESH_COOKIE];

  if (!access_token || !refresh_token) {
    return {
      success: false,
      status: 401,
      message: 'Inicia sessão novamente.'
    };
  }

  const authClient = getClient(env);

  const { data: sessionData, error: sessionError } =
    await authClient.auth.setSession({
      access_token,
      refresh_token
    });

  if (sessionError || !sessionData.session) {
    return {
      success: false,
      status: 401,
      message: 'A sessão expirou. Inicia sessão novamente.'
    };
  }

  const { data: userData, error: userError } =
    await authClient.auth.getUser();

  if (userError || !userData.user) {
    return {
      success: false,
      status: 401,
      message: 'Não foi possível validar a conta.'
    };
  }

  const admin = getAdminClient(env);

  const { data: profile, error: profileError } = await admin
    .from('staff_profiles')
    .select('user_id, full_name, role, active')
    .eq('user_id', userData.user.id)
    .maybeSingle();

  if (profileError) {
    throw new Error('Não foi possível consultar o perfil administrativo.');
  }

  if (!profile || !profile.active) {
    return {
      success: false,
      status: 403,
      message: 'Esta conta não tem acesso administrativo ativo.'
    };
  }

  return {
    success: true,
    user: userData.user,
    profile,
    session: sessionData.session,
    admin
  };
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function safeUser(user) {
  return user ? { id: user.id, email: user.email } : null;
}

async function handleAuth(request, env, path) {
  const supabase = getClient(env);

  if (path === '/api/auth/register' && request.method === 'POST') {
    const body = await readBody(request);
    const email = body?.email;
    const password = body?.password;

    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !email.trim() ||
      password.length < 8
    ) {
      return json({
        success: false,
        message: 'Indica um email válido e uma palavra-passe com pelo menos 8 caracteres.'
      }, 400);
    }

    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: new URL('/', request.url).origin
      }
    });

    if (error) {
      return json({ success: false, message: error.message }, 400);
    }

    return json({
      success: true,
      message: 'Registo processado.',
      user: safeUser(data.user),
      sessionCreated: Boolean(data.session)
    }, 201, data.session ? sessionCookies(data.session) : []);
  }

  if (path === '/api/auth/login' && request.method === 'POST') {
    const body = await readBody(request);
    const email = body?.email;
    const password = body?.password;

    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !email.trim() ||
      !password
    ) {
      return json({
        success: false,
        message: 'Email e palavra-passe são obrigatórios.'
      }, 400);
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password
    });

    if (error || !data.session) {
      return json({
        success: false,
        message: 'Não foi possível iniciar sessão. Verifica os dados e confirma o email, se necessário.'
      }, 401);
    }

    return json({
      success: true,
      user: safeUser(data.user)
    }, 200, sessionCookies(data.session));
  }


  // Enviar email de recuperação de palavra-passe.
  if (path === '/api/auth/recover' && request.method === 'POST') {
    const body = await readBody(request);
    const email = body?.email;

    if (typeof email !== 'string' || !email.trim()) {
      return json({ success: false, message: 'Indica o teu email.' }, 400);
    }

    const origin = new URL(request.url).origin;
    const { error } = await supabase.auth.resetPasswordForEmail(
      email.trim(),
      { redirectTo: `${origin}/?auth=recovery` }
    );

    if (error) {
      return json({
        success: false,
        message: 'Não foi possível enviar o email. Tenta novamente mais tarde.'
      }, 400);
    }

    return json({
      success: true,
      message: 'Se existir uma conta com esse email, receberás instruções para recuperar o acesso.'
    });
  }

  // Reenviar confirmação de registo.
  if (path === '/api/auth/resend-confirmation' && request.method === 'POST') {
    const body = await readBody(request);
    const email = body?.email;

    if (typeof email !== 'string' || !email.trim()) {
      return json({ success: false, message: 'Indica o teu email.' }, 400);
    }

    const origin = new URL(request.url).origin;
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: { emailRedirectTo: origin }
    });

    if (error) {
      return json({
        success: false,
        message: 'Não foi possível reenviar. Verifica o email ou tenta mais tarde.'
      }, 400);
    }

    return json({
      success: true,
      message: 'Se a confirmação ainda estiver pendente, será enviado um novo email.'
    });
  }

  // Validar os tokens recebidos no link de recuperação e criar cookies seguros.
  if (path === '/api/auth/recovery-session' && request.method === 'POST') {
    const body = await readBody(request);
    const access_token = body?.access_token;
    const refresh_token = body?.refresh_token;

    if (
      typeof access_token !== 'string' ||
      typeof refresh_token !== 'string' ||
      !access_token ||
      !refresh_token
    ) {
      return json({ success: false, message: 'Link de recuperação inválido.' }, 400);
    }

    const { data: sessionData, error: sessionError } =
      await supabase.auth.setSession({ access_token, refresh_token });

    if (sessionError || !sessionData.session) {
      return json({
        success: false,
        message: 'O link expirou ou já não é válido. Solicita outro email.'
      }, 401);
    }

    const { data, error } = await supabase.auth.getUser();

    if (error || !data.user) {
      return json({ success: false, message: 'Não foi possível validar o link.' }, 401);
    }

    return json({
      success: true,
      user: safeUser(data.user)
    }, 200, sessionCookies(sessionData.session));
  }

  // Alterar palavra-passe com sessão autenticada.
  if (path === '/api/auth/update-password' && request.method === 'POST') {
    const body = await readBody(request);
    const password = body?.password;

    if (typeof password !== 'string' || password.length < 8) {
      return json({
        success: false,
        message: 'A palavra-passe deve ter pelo menos 8 caracteres.'
      }, 400);
    }

    const cookies = readCookies(request);
    const access_token = cookies[ACCESS_COOKIE];
    const refresh_token = cookies[REFRESH_COOKIE];

    if (!access_token || !refresh_token) {
      return json({ success: false, message: 'Inicia sessão novamente.' }, 401);
    }

    const { data: sessionData, error: sessionError } =
      await supabase.auth.setSession({ access_token, refresh_token });

    if (sessionError || !sessionData.session) {
      return json({ success: false, message: 'A sessão expirou. Inicia sessão novamente.' }, 401, clearCookies());
    }

    const { data, error } = await supabase.auth.updateUser({ password });

    if (error) {
      return json({
        success: false,
        message: 'Não foi possível atualizar a palavra-passe.'
      }, 400);
    }

    return json({
      success: true,
      user: safeUser(data.user),
      message: 'Palavra-passe atualizada com sucesso.'
    }, 200, sessionCookies(sessionData.session));
  }

  if (path === '/api/auth/me' && request.method === 'GET') {
    const cookies = readCookies(request);
    const access_token = cookies[ACCESS_COOKIE];
    const refresh_token = cookies[REFRESH_COOKIE];

    if (!access_token || !refresh_token) {
      return json({
        success: false,
        message: 'Não existe uma sessão ativa.'
      }, 401, clearCookies());
    }

    const { data: sessionData, error: sessionError } =
      await supabase.auth.setSession({ access_token, refresh_token });

    if (sessionError || !sessionData.session) {
      return json({
        success: false,
        message: 'A sessão expirou. Inicia sessão novamente.'
      }, 401, clearCookies());
    }

    const { data, error } = await supabase.auth.getUser();

    if (error || !data.user) {
      return json({
        success: false,
        message: 'Não foi possível validar a sessão.'
      }, 401, clearCookies());
    }

    return json({
      success: true,
      user: safeUser(data.user)
    }, 200, sessionCookies(sessionData.session));
  }

  if (path === '/api/auth/logout' && request.method === 'POST') {
    const cookies = readCookies(request);
    const access_token = cookies[ACCESS_COOKIE];
    const refresh_token = cookies[REFRESH_COOKIE];

    if (access_token && refresh_token) {
      const { error } = await supabase.auth.setSession({
        access_token,
        refresh_token
      });

      if (!error) {
        await supabase.auth.signOut({ scope: 'local' });
      }
    }

    return json({
      success: true,
      message: 'Sessão terminada.'
    }, 200, clearCookies());
  }

  return json({
    success: false,
    message: 'Rota ou método não encontrado.'
  }, 404);
}

async function handleAdmin(request, env, path) {
  if (path === '/api/admin/me' && request.method === 'GET') {
    const context = await getStaffContext(request, env);

    if (!context.success) {
      return json({
        success: false,
        message: context.message
      }, context.status);
    }

    const { data, error } = await context.admin
      .from('staff_permissions')
      .select('permission')
      .eq('user_id', context.user.id);

    if (error) {
      throw new Error('Erro ao consultar permissões.');
    }

    const permissions = context.profile.role === 'owner'
      ? ['*']
      : [...new Set([
          'manage_orders',
          ...data.map(item => item.permission)
        ])];

    return json({
      success: true,
      staff: {
        id: context.user.id,
        email: context.user.email,
        full_name: context.profile.full_name,
        role: context.profile.role,
        active: context.profile.active
      },

      permissions
    }, 200, sessionCookies(context.session));
  }

  if (path === '/api/admin/staff' && request.method === 'GET') {
    const context = await getStaffContext(request, env);

    if (!context.success) {
      return json({
        success: false,
        message: context.message
      }, context.status);
    }

    if (context.profile.role !== 'owner') {
      return json({
        success: false,
        message: 'Apenas um administrador superior pode consultar a equipa.'
      }, 403);
    }

    const { data: staff, error: staffError } = await context.admin
      .from('staff_profiles')
      .select('user_id, full_name, role, active, created_at')
      .order('created_at', { ascending: false });

    if (staffError) {
      throw new Error('Erro ao consultar a equipa.');
    }

    const staffIds = staff.map(item => item.user_id);
    let permissions = [];

    if (staffIds.length > 0) {
      const { data, error } = await context.admin
        .from('staff_permissions')
        .select('user_id, permission')
        .in('user_id', staffIds);

      if (error) {
        throw new Error('Erro ao consultar permissões da equipa.');
      }

      permissions = data;
    }

    const result = staff.map(item => ({
      id: item.user_id,
      full_name: item.full_name,
      role: item.role,
      active: item.active,
      created_at: item.created_at,
      permissions: item.role === 'owner'
        ? ['*']
        : permissions
            .filter(permission => permission.user_id === item.user_id)
            .map(permission => permission.permission)
    }));

    return json({
      success: true,
      staff: result
    }, 200, sessionCookies(context.session));
  }


  if (path === '/api/admin/staff' && request.method === 'POST') {
    const context = await getStaffContext(request, env);

    if (!context.success) {
      return json({ success: false, message: context.message }, context.status);
    }

    if (context.profile.role !== 'owner') {
      return json({
        success: false,
        message: 'Apenas o Owner pode gerir funcionários.'
      }, 403);
    }

    const body = await readBody(request);
    const email = typeof body?.email === 'string'
      ? body.email.trim().toLowerCase()
      : '';
    const fullName = typeof body?.full_name === 'string'
      ? body.full_name.trim()
      : '';
    const role = body?.role;
    const permissions = body?.permissions ?? [];

    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      fullName.length < 2 ||
      fullName.length > 100 ||
      !['owner', 'employee'].includes(role) ||
      !Array.isArray(permissions)
    ) {
      return json({
        success: false,
        message: 'Dados de funcionário inválidos.'
      }, 400);
    }

    const allowed = [
      'manage_products',
      'manage_variants',
      'manage_stock',
      'manage_orders',
      'manage_customers',
      'view_reports',
      'manage_staff'
    ];

    const uniquePermissions = [...new Set(permissions)];

    if (
      uniquePermissions.some(p => !allowed.includes(p)) ||
      (role === 'owner' && uniquePermissions.length > 0)
    ) {
      return json({
        success: false,
        message: 'Permissões inválidas para este perfil.'
      }, 400);
    }

    // Procurar uma conta existente pelo email.
    let existingUser = null;
    let page = 1;
    const perPage = 1000;

    while (!existingUser) {
      const { data, error } =
        await context.admin.auth.admin.listUsers({
          page,
          perPage
        });

      if (error) throw error;

      const users = data?.users ?? [];
      existingUser = users.find(user =>
        user.email?.toLowerCase() === email
      );

      if (existingUser || users.length < perPage) break;
      page++;
    }

    let newUserId;
    let createdNewUser = false;

    if (existingUser) {
      newUserId = existingUser.id;

      const { data: existingProfile, error: profileCheckError } =
        await context.admin
          .from('staff_profiles')
          .select('user_id')
          .eq('user_id', newUserId)
          .maybeSingle();

      if (profileCheckError) throw profileCheckError;

      if (existingProfile) {
        return json({
          success: false,
          message: 'Esta conta já possui um perfil de funcionário.'
        }, 409);
      }
    } else {
      const { data: invited, error: inviteError } =
        await context.admin.auth.admin.inviteUserByEmail(email, {
          data: { full_name: fullName },
          redirectTo: new URL('/', request.url).origin
        });

      if (inviteError || !invited.user) {
        return json({
          success: false,
          message: 'Não foi possível convidar esta conta.'
        }, 400);
      }

      newUserId = invited.user.id;
      createdNewUser = true;
    }

    const { data: createdProfile, error: createProfileError } =
      await context.admin.rpc('create_staff_profile', {
        target_user_id: newUserId,
        target_full_name: fullName,
        target_role: role,
        target_permissions: uniquePermissions
      });

    if (createProfileError || !createdProfile?.length) {
      if (createdNewUser) {
        const { error: cleanupUserError } =
          await context.admin.auth.admin.deleteUser(newUserId);

        if (cleanupUserError) {
          console.error(
            'Falha ao limpar utilizador convidado:',
            cleanupUserError.message
          );
        }
      }

      console.error(
        'Falha na criação transacional do perfil:',
        createProfileError?.message || 'Nenhum perfil devolvido'
      );

      throw new Error('Não foi possível criar o perfil e guardar as permissões.');
    }

    return json({
      success: true,
      message: createdNewUser
        ? 'Convite enviado e perfil criado.'
        : role === 'owner'
          ? 'Cliente promovido a Owner com sucesso.'
          : 'Cliente promovido a funcionário com sucesso.',
      staff: {
        id: newUserId,
        email,
        full_name: fullName,
        role,
        active: true
      }
    }, 201, sessionCookies(context.session));
  }


  const statusMatch = path.match(/^\/api\/admin\/staff\/([0-9a-f-]+)\/status$/i);

  if (statusMatch && request.method === 'PATCH') {
    const context = await getStaffContext(request, env);

    if (!context.success) {
      return json({
        success: false,
        message: context.message
      }, context.status);
    }

    if (context.profile.role !== 'owner') {
      return json({
        success: false,
        message: 'Apenas um administrador superior pode alterar contas.'
      }, 403);
    }

    const body = await readBody(request);

    if (typeof body?.active !== 'boolean') {
      return json({
        success: false,
        message: 'Indica um estado válido.'
      }, 400);
    }

    const targetId = statusMatch[1];

    if (targetId === context.user.id && body.active === false) {
      return json({
        success: false,
        message: 'Não podes desativar a tua própria conta.'
      }, 403);
    }

    const { data, error } = await context.admin
      .rpc('set_staff_active', {
        target_user_id: targetId,
        new_active: body.active
      });

    if (error) {
      if (error.message.includes('LAST_ACTIVE_OWNER')) {
        return json({
          success: false,
          message: 'Não podes desativar o último administrador superior ativo.'
        }, 409);
      }

      if (error.message.includes('STAFF_NOT_FOUND')) {
        return json({
          success: false,
          message: 'Conta não encontrada.'
        }, 404);
      }

      throw new Error('Não foi possível atualizar a conta.');
    }

    const updated = Array.isArray(data) ? data[0] : data;

    if (!updated) {
      throw new Error('Não foi possível atualizar a conta.');
    }

    return json({
      success: true,
      message: body.active ? 'Conta ativada.' : 'Conta desativada.',
      staff: updated
    }, 200, sessionCookies(context.session));
  }

  return json({
    success: false,
    message: 'Rota administrativa não encontrada.'
  }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/status' && request.method === 'GET') {
      return json({
        success: true,
        store: 'THINK GLOW',
        message: 'Servidor online'
      });
    }

if (url.pathname.startsWith('/api/admin/')) {
  try {
    return await handleAdmin(request, env, url.pathname);
  } catch (error) {
    console.error('Erro administrativo:', error.message);

    return json({
      success: false,
      message: 'Erro interno na área administrativa.'
    }, 500);
  }
}

    if (url.pathname.startsWith('/api/auth/')) {
      try {
        return await handleAuth(request, env, url.pathname);
      } catch (error) {
        console.error('Erro na API:', error.message);

        return json({
          success: false,
          message: 'Erro interno ao processar o pedido.'
        }, 500);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
