import { ChangeDetectionStrategy, Component, input } from "@angular/core";

import { TreeNode } from "@bitwarden/common/vault/models/domain/tree-node";
import { NavigationModule } from "@bitwarden/components";

import { SmProjectNode } from "./sm-project-tree";

/** The projects in the side menu. One named "web/shop" is inside "web", like nested collections. */
@Component({
  selector: "app-sm-project-nav",
  template: `
    @for (project of projects(); track project.node.id) {
      @if (project.children.length > 0) {
        <bit-nav-group
          icon="bwi-collection"
          [text]="project.node.name"
          [route]="['projects', project.node.id]"
          [open]="true"
          [disableToggleOnClick]="true"
        >
          <app-sm-project-nav [projects]="project.children" />
        </bit-nav-group>
      } @else {
        <bit-nav-item
          icon="bwi-collection"
          [text]="project.node.name"
          [route]="['projects', project.node.id]"
        ></bit-nav-item>
      }
    }
  `,
  imports: [NavigationModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SmProjectNavComponent {
  readonly projects = input.required<TreeNode<SmProjectNode>[]>();
}
