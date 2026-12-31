import { ScrollingModule } from "@angular/cdk/scrolling";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { Params } from "@angular/router";
import { lastValueFrom } from "rxjs";

import { NoResults } from "@bitwarden/assets/svg";
import { CopyClickDirective, ScrollLayoutDirective, SearchModule } from "@bitwarden/components";

import { HeaderModule } from "../../layouts/header/header.module";
import { SharedModule } from "../../shared";
import { confirmFor } from "../shared/confirm-dialog.component";
import { SmMachineAccount } from "../shared/secrets-manager.models";
import { SecretsManagerService } from "../shared/secrets-manager.service";
import { SmListComponent } from "../shared/sm-list.component";

import { MachineAccountTab, openMachineAccountDialog } from "./machine-account-dialog.component";

type MachineAccountRow = SmMachineAccount & { checked?: boolean };

@Component({
  selector: "app-sm-machine-accounts",
  templateUrl: "machine-accounts.component.html",
  imports: [
    CopyClickDirective,
    HeaderModule,
    ScrollingModule,
    ScrollLayoutDirective,
    SearchModule,
    SharedModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MachineAccountsComponent extends SmListComponent<MachineAccountRow> {
  private readonly secretsManagerService = inject(SecretsManagerService);

  protected readonly emptyIcon = NoResults;
  protected readonly Tab = MachineAccountTab;

  protected async load({ organizationId }: Params): Promise<MachineAccountRow[]> {
    return await this.secretsManagerService.getMachineAccounts(organizationId);
  }

  protected async add() {
    await this.openDialog();
  }

  protected async edit(account: MachineAccountRow, tab?: MachineAccountTab) {
    await this.openDialog(account, tab);
  }

  private async openDialog(account?: SmMachineAccount, tab?: MachineAccountTab) {
    const dialog = openMachineAccountDialog(this.dialogService, {
      organizationId: account?.organizationId ?? this.organizationId,
      account,
      tab,
    });
    await lastValueFrom(dialog.closed);
    // Also when it was cancelled: the name can be saved although the access could not
    this.refresh();
  }

  protected async delete(accounts: MachineAccountRow[]) {
    if (accounts.length === 0) {
      return;
    }
    const one = accounts.length === 1;
    const confirmed = await confirmFor(this.dialogService, {
      titleKey: one ? "deleteMachineAccount" : "deleteMachineAccounts",
      textKey: "smDeleteMachineAccountsDesc",
      acceptKey: "delete",
      entries: accounts,
    });
    if (!confirmed) {
      return;
    }
    await this.change(async () => {
      await this.secretsManagerService.deleteMachineAccounts(accounts.map(({ id }) => id));
      this.showSuccess(one ? "deleteMachineAccountToast" : "deleteMachineAccountsToast");
    });
  }
}
