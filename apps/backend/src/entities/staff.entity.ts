import {
  Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, ManyToMany, JoinTable,
  CreateDateColumn, UpdateDateColumn, DeleteDateColumn, Index,
} from 'typeorm';
import { Provider } from './provider.entity';
import { Service } from './service.entity';

/**
 * A team member of a salon/barbershop (spec 1.0.7 §1.1).
 * No login in 1.0.7 — only the owner (`provider.userId`) logs in. Soft-deleted.
 */
@Entity('staff')
@Index(['providerId'])
export class Staff {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  providerId: string;

  @ManyToOne(() => Provider)
  @JoinColumn({ name: 'providerId' })
  provider: Provider;

  /**
   * Owner's own entry = owner's userId; NULL for other team members.
   * Unique only among non-deleted rows (partial unique index `uq_staff_userId_active`,
   * migration-enforced) so an owner entry can be removed and created again. Not a FK — spec §1.1.
   */
  @Column({ type: 'uuid', nullable: true })
  userId: string | null;

  /** At most one `isOwner = true` per provider (partial unique index, migration-enforced). */
  @Column({ type: 'boolean', default: false })
  isOwner: boolean;

  @Column({ type: 'varchar', length: 60 })
  displayName: string;

  @Column({ type: 'varchar', nullable: true })
  avatarUrl: string | null;

  /** Never set for the owner entry (spec §2 rule 6). */
  @Column({ type: 'varchar', length: 254, nullable: true })
  email: string | null;

  /** Set when an e-mail + consent is saved. */
  @Column({ type: 'timestamptz', nullable: true })
  emailConsentAt: Date | null;

  /** Set by the unsubscribe link (or bounce, later). */
  @Column({ type: 'timestamptz', nullable: true })
  emailOptOutAt: Date | null;

  /** Legacy sha256 column, unused since HAI-19 (the unsubscribe token is a stable HMAC now). */
  @Column({ type: 'varchar', length: 64, nullable: true, unique: true })
  emailUnsubscribeTokenHash: string | null;

  @Column({ type: 'boolean', default: true })
  isBookable: boolean;

  @Column({ type: 'int', default: 0 })
  sortOrder: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn()
  deletedAt: Date | null;

  /** Services this team member offers (`staff_services` join table). */
  @ManyToMany(() => Service)
  @JoinTable({
    name: 'staff_services',
    joinColumn: { name: 'staffId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'serviceId', referencedColumnName: 'id' },
  })
  services: Service[];
}
