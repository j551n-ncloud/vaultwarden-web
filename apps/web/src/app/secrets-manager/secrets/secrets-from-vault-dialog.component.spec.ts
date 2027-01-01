import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { ValidationService } from "@bitwarden/common/platform/abstractions/validation.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { DIALOG_DATA, DialogRef, DialogService, ToastService } from "@bitwarden/components";

import { SmSecretListItem } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";

import { SecretsFromVaultDialogComponent } from "./secrets-from-vault-dialog.component";
import { PickedField } from "./vault-picker-dialog.component";

const cipher = Object.assign(new CipherView(), { id: "c1", name: "Shop" });
const link = (field: "username" | "password") => ({
  cipherId: "c1",
  field,
  fieldName: null as string | null,
  cipherRevisionDate: new Date("2026-05-01"),
});
const picked = [
  { cipher, field: "username", fieldName: null, value: "admin", link: link("username") },
  { cipher, field: "password", fieldName: null, value: "a\r\nb", link: link("password") },
  { cipher, field: "custom", fieldName: "Twice", value: "copied", link: null },
] as PickedField[];

const existing = (originalName: string, projectId: string | null) =>
  ({ originalName, project: projectId && { id: projectId } }) as SmSecretListItem;

describe("secrets from the vault", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  const dialogRef = mock<DialogRef<boolean>>();
  const onCreated = jest.fn();
  let destroy: () => void;

  /** Without the template, only what it would call. */
  async function open({ name = "", note = "" } = {}) {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: DIALOG_DATA,
          useValue: {
            organizationId: "o1",
            projects: [],
            picked,
            name,
            projectId: "p1",
            note,
            onCreated,
          },
        },
        { provide: DialogRef, useValue: dialogRef },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: SecretsManagerService, useValue: secretsManagerService },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: ValidationService, useValue: mock<ValidationService>() },
      ],
    });
    TestBed.overrideComponent(SecretsFromVaultDialogComponent, {
      set: { template: "", imports: [] },
    });
    const fixture = TestBed.createComponent(SecretsFromVaultDialogComponent);
    await fixture.whenStable();
    destroy = () => fixture.destroy();
    return fixture.componentInstance as any;
  }

  const sent = () => secretsManagerService.createSecret.mock.calls.map(([, input]) => input);
  const type = (dialog: any, index: number, name: string) =>
    dialog.form.controls.names.at(index).setValue(name);

  beforeEach(() => {
    jest.resetAllMocks();
    secretsManagerService.getSecrets.mockResolvedValue([]);
  });

  it("creates a secret for each value, with its connection", async () => {
    const dialog = await open({ note: "for the shop" });
    type(dialog, 1, "DB_PASSWORD");

    await dialog.submit();

    const shared = { projectId: "p1", note: "for the shop" };
    expect(sent()).toEqual([
      { ...shared, name: "SHOP_USERNAME", value: "admin", link: link("username") },
      { ...shared, name: "DB_PASSWORD", value: "a\r\nb", link: link("password") },
      { ...shared, name: "SHOP_TWICE", value: "copied" },
    ]);
    expect(onCreated).toHaveBeenCalledTimes(3);
    expect(dialogRef.close).toHaveBeenCalledWith(true);
  });

  it("starts the names with the one which was typed before", async () => {
    const dialog = await open({ name: " blog db " });

    expect(dialog.form.value.names).toEqual([
      "BLOG_DB_USERNAME",
      "BLOG_DB_PASSWORD",
      "BLOG_DB_TWICE",
    ]);
  });

  it("only creates the missing ones after a failure", async () => {
    const dialog = await open();
    secretsManagerService.createSecret
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error("offline"));

    await expect(dialog.submit()).rejects.toThrow("offline");

    expect([...dialog.created()]).toEqual([0]);
    expect(dialog.form.controls.names.at(0).disabled).toBe(true);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(dialogRef.close).not.toHaveBeenCalled();

    await dialog.submit();

    expect(sent().map(({ name }) => name)).toEqual([
      "SHOP_USERNAME",
      "SHOP_PASSWORD",
      "SHOP_PASSWORD",
      "SHOP_TWICE",
    ]);
    expect(dialogRef.close).toHaveBeenCalledWith(true);
  });

  it("keeps the project from the first created secret on", async () => {
    const dialog = await open();
    secretsManagerService.createSecret.mockRejectedValueOnce(new Error("offline"));
    await expect(dialog.submit()).rejects.toThrow("offline");
    expect(dialog.form.controls.projectId.disabled).toBe(false);

    secretsManagerService.createSecret
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error("offline"));
    await expect(dialog.submit()).rejects.toThrow("offline");
    expect(dialog.form.controls.projectId.disabled).toBe(true);

    await dialog.submit();

    expect(sent().map(({ projectId }) => projectId)).toEqual(["p1", "p1", "p1", "p1", "p1"]);
  });

  it("shows a name as taken when it was saved although the answer got lost", async () => {
    const dialog = await open();
    secretsManagerService.createSecret.mockRejectedValueOnce(new Error("offline"));
    secretsManagerService.getSecrets.mockResolvedValue([existing("SHOP_USERNAME", "p1")]);

    await expect(dialog.submit()).rejects.toThrow("offline");

    expect(dialog.taken()).toEqual([true, false, false]);
  });

  it("warns about names of the same project and of the other values", async () => {
    secretsManagerService.getSecrets.mockResolvedValue([
      existing("SHOP_USERNAME", "p1"),
      existing("SHOP_PASSWORD", "p2"),
      existing("SHOP_TWICE", null),
    ]);
    const dialog = await open();
    expect(dialog.taken()).toEqual([true, false, false]);

    dialog.form.controls.projectId.setValue(null);
    expect(dialog.taken()).toEqual([false, false, true]);

    type(dialog, 0, "SHOP_PASSWORD");
    expect(dialog.taken()).toEqual([true, true, true]);
  });

  it("saves nothing while a name is missing", async () => {
    const dialog = await open();
    type(dialog, 2, " ");

    await dialog.submit();

    expect(sent()).toEqual([]);
  });

  it("closes when the names of the project can't be loaded", async () => {
    secretsManagerService.getSecrets.mockRejectedValue(new Error("offline"));

    await open();

    expect(dialogRef.close).toHaveBeenCalledWith();
  });

  it("creates no further secret once it was closed", async () => {
    const dialog = await open();
    secretsManagerService.createSecret.mockImplementation(async () => destroy());

    await dialog.submit();

    expect(secretsManagerService.createSecret).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(ToastService).showToast).not.toHaveBeenCalled();
  });
});
