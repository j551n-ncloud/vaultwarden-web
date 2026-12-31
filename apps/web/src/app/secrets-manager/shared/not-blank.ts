import { AbstractControl, ValidationErrors } from "@angular/forms";

/** `Validators.required` also accepts spaces. */
export function notBlank({ value }: AbstractControl<string>): ValidationErrors | null {
  return value.trim() === "" ? { required: true } : null;
}
