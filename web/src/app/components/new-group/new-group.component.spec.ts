import { HttpClient } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { DialogRef } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import type { StandardResponse } from '../../services/model';
import { RelationshipService } from '../../services/relationship.service';
import { ToastService } from '../../services/toast.service';
import { NewGroupComponent } from './new-group.component';

describe('NewGroupComponent', () => {
  function configure(overrides?: {
    createGroup?: ReturnType<typeof vi.fn>;
  }) {
    const createGroup = overrides?.createGroup ?? vi.fn();
    const close = vi.fn<(result?: unknown) => void>();
    TestBed.configureTestingModule({
      imports: [NewGroupComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
        { provide: ToastService, useValue: { warn: vi.fn() } },
        { provide: RelationshipService, useValue: { createGroup } },
        { provide: DialogService, useValue: {} },
        {
          provide: DialogRef,
          useValue: new DialogRef(close, new AbortController().signal),
        },
        { provide: HttpClient, useValue: {} },
      ],
    });
    return { createGroup, close };
  }

  function createComponent() {
    configure();
    return TestBed.createComponent(NewGroupComponent).componentInstance;
  }

  it('counts and limits group name and description by Unicode code points', () => {
    const component = createComponent();

    component.onNameInput('😀'.repeat(40));
    component.onDescInput('🧪'.repeat(300));

    expect(component.name()).toBe('😀'.repeat(31));
    expect(component.nameLength()).toBe(31);
    expect(component.description()).toBe('🧪'.repeat(240));
    expect(component.descriptionLength()).toBe(240);
  });

  it('renders the primary create action in the top-right page header slot instead of a bottom panel', () => {
    configure();
    const fixture = TestBed.createComponent(NewGroupComponent);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const headerAction = element.querySelector<HTMLButtonElement>(
      'app-page-header button[pageHeaderAction]',
    );
    expect(headerAction).not.toBeNull();
    expect(headerAction?.disabled).toBe(true);
    expect(element.querySelector('.panel-actions')).toBeNull();

    fixture.componentInstance.onNameInput('Team');
    fixture.detectChanges();
    expect(headerAction?.disabled).toBe(false);
  });

  it('allows only one create request while submission is pending', () => {
    const response = new Subject<StandardResponse<{ groupId: number }>>();
    const { createGroup, close } = configure({
      createGroup: vi.fn().mockReturnValue(response),
    });
    const component =
      TestBed.createComponent(NewGroupComponent).componentInstance;
    component.name.set('Team');

    component.confirm();
    component.confirm();

    expect(createGroup).toHaveBeenCalledTimes(1);
    expect(createGroup).toHaveBeenCalledWith({
      name: 'Team',
      avatar: undefined,
      description: undefined,
    });
    expect(component.submitting()).toBe(true);
    response.next({ code: 10000, message: 'invalid' });
    response.complete();
    expect(component.submitting()).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });
});
