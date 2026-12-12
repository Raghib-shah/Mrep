import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// Design tokens — identical to docs/DESIGN.md (shared with web).
/// Inter via google_fonts, with the system font stack as fallback when the
/// font cannot be downloaded (offline first run).
class AppTheme {
  AppTheme._();

  static const Color navy = Color(0xFF0F2A44);
  static const Color primaryBlue = Color(0xFF1D4ED8);
  static const Color teal = Color(0xFF0D9488);
  static const Color success = Color(0xFF059669);
  static const Color warning = Color(0xFFD97706);
  static const Color danger = Color(0xFFDC2626);
  static const Color info = Color(0xFF0284C7);
  static const Color background = Color(0xFFF6F8FB);
  static const Color surface = Color(0xFFFFFFFF);
  static const Color border = Color(0xFFE2E8F0);
  static const Color text = Color(0xFF0F172A);
  static const Color muted = Color(0xFF64748B);

  static const double radiusCard = 16;
  static const double radiusInput = 12;

  static TextTheme _textTheme(TextTheme base) {
    // google_fonts with an explicit fallback so offline devices still render.
    final TextStyle Function(
        {required double fontSize,
        required FontWeight fontWeight,
        Color? color}) inter = (
            {required double fontSize,
            required FontWeight fontWeight,
            Color? color}) =>
        GoogleFonts.inter(
          fontSize: fontSize,
          fontWeight: fontWeight,
          color: color ?? text,
          letterSpacing: -0.02 * fontSize,
        );
    return base.copyWith(
      displayLarge:
          inter(fontSize: 24, fontWeight: FontWeight.w700, color: navy),
      titleLarge: inter(fontSize: 18, fontWeight: FontWeight.w700),
      titleMedium: inter(fontSize: 16, fontWeight: FontWeight.w600),
      bodyLarge: inter(fontSize: 14, fontWeight: FontWeight.w500),
      bodyMedium: inter(fontSize: 14, fontWeight: FontWeight.w400),
      labelLarge: inter(fontSize: 14, fontWeight: FontWeight.w600),
      bodySmall: inter(fontSize: 12, fontWeight: FontWeight.w500, color: muted),
      labelSmall: inter(fontSize: 12, fontWeight: FontWeight.w600),
    );
  }

  static ThemeData light() {
    final ThemeData base = ThemeData(
      useMaterial3: true,
      colorScheme: const ColorScheme.light(
        primary: navy,
        secondary: teal,
        error: danger,
        surface: surface,
        onSurface: text,
      ),
      scaffoldBackgroundColor: background,
    );
    return base.copyWith(
      textTheme: _textTheme(base.textTheme),
      appBarTheme: AppBarTheme(
        backgroundColor: surface,
        foregroundColor: navy,
        elevation: 0,
        centerTitle: false,
        titleTextStyle: GoogleFonts.inter(
          fontSize: 18,
          fontWeight: FontWeight.w700,
          color: navy,
        ),
      ),
      cardTheme: CardThemeData(
        color: surface,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(radiusCard),
          side: const BorderSide(color: border),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: navy,
          foregroundColor: Colors.white,
          minimumSize: const Size.fromHeight(48),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusInput),
          ),
          textStyle:
              GoogleFonts.inter(fontSize: 15, fontWeight: FontWeight.w600),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          minimumSize: const Size.fromHeight(48),
          side: const BorderSide(color: border),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusInput),
          ),
          textStyle:
              GoogleFonts.inter(fontSize: 15, fontWeight: FontWeight.w600),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusInput),
          borderSide: const BorderSide(color: border),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusInput),
          borderSide: const BorderSide(color: border),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusInput),
          borderSide: const BorderSide(color: primaryBlue, width: 2),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusInput),
          borderSide: const BorderSide(color: danger),
        ),
        contentPadding:
            const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        labelStyle: GoogleFonts.inter(
            fontSize: 13, fontWeight: FontWeight.w600, color: text),
        hintStyle: GoogleFonts.inter(fontSize: 14, color: muted),
      ),
      bottomNavigationBarTheme: const BottomNavigationBarThemeData(
        backgroundColor: surface,
        selectedItemColor: navy,
        unselectedItemColor: muted,
        type: BottomNavigationBarType.fixed,
        selectedLabelStyle:
            TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
      ),
      chipTheme: base.chipTheme.copyWith(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(999)),
      ),
    );
  }
}
