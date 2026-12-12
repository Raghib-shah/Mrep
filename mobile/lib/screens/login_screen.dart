import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import '../utils/validators.dart';
import '../widgets/app_widgets.dart';

/// Login (ACC-5). Demo logins from CONTRACT.md: mr.ali / mr.sara / mr.bilal
/// (demo mode needs no password — see SeedData). When the API is unreachable
/// the app enters Demo mode on local seed data; a wrong password against the
/// real API never enters demo mode.
/// automatically and says so on screen.
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final GlobalKey<FormState> _formKey = GlobalKey<FormState>();
  final TextEditingController _loginId = TextEditingController();
  final TextEditingController _password = TextEditingController();
  bool _obscure = true;

  @override
  void dispose() {
    _loginId.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    final AppState state = context.read<AppState>();
    final bool ok = await state.login(_loginId.text.trim(), _password.text);
    if (!mounted) return;
    if (!ok) {
      showAppSnack(context, state.error ?? 'Sign-in failed.', isError: true);
      return;
    }
    if (state.user?.mustChangePassword == true) {
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => const ChangePasswordScreen(isForced: true),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                const SizedBox(height: 32),
                const BrandHeader(),
                const SizedBox(height: 8),
                const Text(
                  'Sign in with the login ID and password your manager gave you.',
                  style: TextStyle(color: Color(0xFF64748B)),
                ),
                const SizedBox(height: 32),
                TextFormField(
                  controller: _loginId,
                  decoration: const InputDecoration(
                    labelText: 'Login ID',
                    hintText: 'e.g. mr.ali',
                    prefixIcon: Icon(Icons.person_outline),
                  ),
                  textInputAction: TextInputAction.next,
                  autocorrect: false,
                  validator: validateLoginId,
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _password,
                  decoration: InputDecoration(
                    labelText: 'Password',
                    prefixIcon: const Icon(Icons.lock_outline),
                    suffixIcon: IconButton(
                      icon: Icon(
                          _obscure ? Icons.visibility_off : Icons.visibility),
                      onPressed: () => setState(() => _obscure = !_obscure),
                    ),
                  ),
                  obscureText: _obscure,
                  validator: validatePassword,
                  onFieldSubmitted: (_) => _submit(),
                ),
                const SizedBox(height: 8),
                const Text(
                  'Five wrong attempts lock the account briefly. '
                  'Forgot your password? Ask your manager for a new temporary password.',
                  style: TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                ),
                const SizedBox(height: 24),
                ElevatedButton(
                  onPressed: state.loading ? null : _submit,
                  child: state.loading
                      ? const SizedBox(
                          height: 20,
                          width: 20,
                          child: CircularProgressIndicator(
                            color: Colors.white,
                            strokeWidth: 2,
                          ),
                        )
                      : const Text('Sign in'),
                ),
                if (state.error != null) ...<Widget>[
                  const SizedBox(height: 16),
                  Text(
                    state.error!,
                    style:
                        const TextStyle(color: Color(0xFFDC2626), fontSize: 13),
                  ),
                ],
                const SizedBox(height: 32),
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Text('Demo accounts (Nova Pharma)',
                            style: TextStyle(fontWeight: FontWeight.w700)),
                        SizedBox(height: 8),
                        // SECURITY-AUDIT fix: demo passwords were printed
                        // here and shipped in the APK. Demo mode needs no
                        // password — enter a login ID to preview that role.
                        Text('mr.ali — Ali Khan, Clifton/Defence'),
                        Text('mr.sara — Sara Malik, Gulshan'),
                        Text('mr.bilal — Bilal Hussain, Saddar/Korangi'),
                        SizedBox(height: 8),
                        Text(
                          'If the server is unreachable the app runs in Demo mode on this data. '
                          'Demo logins need no password; real accounts always sign in on the server.',
                          style:
                              TextStyle(fontSize: 12, color: Color(0xFF64748B)),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Forced password change (ACC-6): the temporary password becomes invalid
/// after this screen; no manager ever knows the real password.
class ChangePasswordScreen extends StatefulWidget {
  const ChangePasswordScreen({this.isForced = false, super.key});

  final bool isForced;

  @override
  State<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends State<ChangePasswordScreen> {
  final GlobalKey<FormState> _formKey = GlobalKey<FormState>();
  final TextEditingController _current = TextEditingController();
  final TextEditingController _next = TextEditingController();
  final TextEditingController _confirm = TextEditingController();

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    final AppState state = context.read<AppState>();
    final bool ok = await state.changePassword(_current.text, _next.text);
    if (!mounted) return;
    if (ok) {
      // Password change revokes the session server-side; AppState has
      // cleared it, so popping lands on the login screen.
      showAppSnack(context,
          'Password changed. Please sign in again with your new password.');
      Navigator.of(context).pop();
    } else {
      showAppSnack(context, state.error ?? 'Could not change password.',
          isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    return Scaffold(
      appBar: AppBar(title: const Text('Change password')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              if (widget.isForced)
                const Card(
                  child: Padding(
                    padding: EdgeInsets.all(16),
                    child: Text(
                      'This is your first login with a temporary password. '
                      'Set a new password before anything else.',
                      style: TextStyle(fontWeight: FontWeight.w600),
                    ),
                  ),
                ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _current,
                decoration: const InputDecoration(
                    labelText: 'Current / temporary password'),
                obscureText: true,
                validator: validatePassword,
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _next,
                decoration: const InputDecoration(
                  labelText: 'New password',
                  helperText:
                      'At least 8 characters, with upper, lower and a digit.',
                ),
                obscureText: true,
                validator: validateNewPassword,
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _confirm,
                decoration:
                    const InputDecoration(labelText: 'Confirm new password'),
                obscureText: true,
                validator: (String? v) =>
                    v == _next.text ? null : 'Passwords do not match',
              ),
              const SizedBox(height: 24),
              ElevatedButton(
                onPressed: state.loading ? null : _submit,
                child: const Text('Save new password'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
